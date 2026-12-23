import XCTest
import CryptoKit
import WebKit
import GezelModelStorage
@testable import App

/// Keeps the phone awake for a whole run and counts the times it locked anyway.
/// Turning Auto-Lock off once, before the app had settled on screen, was not
/// enough: a phone unlocked just before launch locked itself two minutes in and
/// ended the run (2026-12-22). So it is turned off again whenever the app comes
/// to the front, and on a timer.
@MainActor
private final class ScreenHold {
    private(set) var locks = 0
    private let original = UIApplication.shared.isIdleTimerDisabled
    private var observers: [NSObjectProtocol] = []
    private var timer: Timer?

    init(stage: @escaping (String) -> Void) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.renew() }
        })
        observers.append(center.addObserver(forName: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.locks += 1
                stage("phone-locked autoLockOff=\(UIApplication.shared.isIdleTimerDisabled) lowPower=\(ProcessInfo.processInfo.isLowPowerModeEnabled)")
            }
        })
        timer = Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.renew() }
        }
        renew()
    }

    /// Setting a value it already holds may never reach the system, so it is
    /// cleared first and set on the next pass of the run loop.
    private func renew() {
        guard timer != nil else { return }
        UIApplication.shared.isIdleTimerDisabled = false
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                if self?.timer != nil { UIApplication.shared.isIdleTimerDisabled = true }
            }
        }
    }

    func release() {
        timer?.invalidate()
        timer = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        UIApplication.shared.isIdleTimerDisabled = original
    }
}

/// Runs only when explicitly selected. The suite is a test-bundle resource, not an app hook.
final class MobileProductEvalTests: XCTestCase {
    /// Runs one script (base64 in GEZEL_DEVICE_PROBE) in the installed product
    /// and prints its JSON result: a quick check on a real device without the
    /// eval's product isolation, so the script owns its own cleanup. Opt-in.
    @MainActor
    func testDeviceProbe() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let encoded = env["GEZEL_DEVICE_PROBE"], let data = Data(base64Encoded: encoded),
              let source = String(data: data, encoding: .utf8) else {
            throw XCTSkip("Device probes are opt-in")
        }
        let screen = ScreenHold { print("MOBILE_EVAL_STAGE \($0)") }
        addTeardownBlock { @MainActor in screen.release() }
        var candidate: WKWebView?
        for _ in 0..<100 {
            candidate = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows).compactMap { $0.rootViewController as? MainViewController }.first?.webView
            if candidate != nil { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let view = try XCTUnwrap(candidate)
        var ready = false
        for _ in 0..<600 {
            if (try? await view.evaluateJavaScript("Boolean(window.__GEZEL__?.fetch && document.querySelector('[data-testid=\"app-sidebar\"]'))")) as? Bool == true { ready = true; break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertTrue(ready, "Packaged product did not initialize")
        _ = try await view.evaluateJavaScript("window.__gezelProbe=null;window.__gezelProbeProgress='';(async()=>{\(source)})().then(value=>window.__gezelProbe={value:JSON.stringify(value)},error=>window.__gezelProbe={error:String(error.message||error)+'\\n'+String(error.stack||'')});true")
        let seconds = TimeInterval(env["GEZEL_DEVICE_PROBE_SECONDS"] ?? "3600") ?? 3600
        let deadline = Date().addingTimeInterval(seconds)
        var progress = ""
        while Date() < deadline {
            if let line = try await view.evaluateJavaScript("window.__gezelProbeProgress||''") as? String, line != progress {
                progress = line
                print("DEVICE_PROBE_PROGRESS \(line)")
            }
            if let result = try await view.evaluateJavaScript("window.__gezelProbe||null") as? [String: Any] {
                if let error = result["error"] as? String { XCTFail("DEVICE_PROBE_ERROR \(error)") }
                print("DEVICE_PROBE_RESULT \(result["value"] as? String ?? "null")")
                return
            }
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
        XCTFail("DEVICE_PROBE_TIMEOUT after \(seconds) seconds")
    }

    @MainActor
    func testRealProviderProductEvals() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["GEZEL_MOBILE_EVAL"] == "1" else {
            throw XCTSkip("Quality evals are opt-in; use the mobile eval launcher")
        }
        // On a physical device Auto-Lock would background the app mid-run,
        // which suspends inference; the eval owns the screen until it ends.
        let screen = ScreenHold { print("MOBILE_EVAL_STAGE \($0)") }
        addTeardownBlock { @MainActor in screen.release() }
        var candidate: WKWebView?
        var host: MainViewController?
        for _ in 0..<100 {
            host = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows).compactMap { $0.rootViewController as? MainViewController }.first
            candidate = host?.webView
            if candidate != nil { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let view = try XCTUnwrap(candidate)
        func stage(_ value: String) { print("MOBILE_EVAL_STAGE \(value)") }
        // The same budgets as the Android harness. A CI simulator has taken 83 s
        // to load the page and over 60 s to finish the contract checks; a phase
        // abandoned mid-run also leaves its contract provider installed for the next.
        func runAsync(_ source: String, seconds: TimeInterval = 180) async throws -> Any? {
            _ = try await view.evaluateJavaScript("window.__gezelEvalPhase=null;(async()=>{\(source)})().then(value=>window.__gezelEvalPhase={value},error=>window.__gezelEvalPhase={error:String(error.message||error)+'\\n'+String(error.stack||'')});true")
            let deadline = Date().addingTimeInterval(seconds)
            while Date() < deadline {
                if let result = try await view.evaluateJavaScript("window.__gezelEvalPhase||null") as? [String: Any] {
                    if let error = result["error"] as? String {
                        throw NSError(domain: "MobileEval", code: 4, userInfo: [NSLocalizedDescriptionKey: error])
                    }
                    return result["value"]
                }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            throw NSError(domain: "MobileEval", code: 5, userInfo: [NSLocalizedDescriptionKey: "Native JavaScript phase exceeded \(seconds) seconds"])
        }
        func waitForApp() async throws {
            // A locked phone refuses the files the app opens at launch, so time
            // spent locked is not counted against the app.
            try await awaitUnlocked("load the app", seconds: 1800)
            let deadline = Date().addingTimeInterval(120)
            while Date() < deadline {
                if (try? await view.evaluateJavaScript("Boolean(!window.__gezelEvalReloading && window.__GEZEL__?.fetch && document.querySelector('[data-testid=\"app-sidebar\"]') && window.Capacitor?.Plugins?.GezelMobile)")) as? Bool == true { return }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            throw NSError(domain: "MobileEval", code: 1, userInfo: [NSLocalizedDescriptionKey: "Packaged product did not initialize"])
        }
        // A locked phone refuses every protected product file ("You don't
        // have permission to save config.json"). A run that moved the product
        // aside then could not restore it either, and left the person's data
        // in a backup folder. Nothing moves until the phone is unlocked.
        func awaitUnlocked(_ purpose: String, seconds: TimeInterval) async throws {
            let deadline = Date().addingTimeInterval(seconds)
            var announced = false
            while !UIApplication.shared.isProtectedDataAvailable {
                if !announced { stage("waiting-for-unlock \(purpose)"); announced = true }
                if Date() >= deadline {
                    throw NSError(domain: "MobileEval", code: 11, userInfo: [NSLocalizedDescriptionKey: "Unlock the phone to \(purpose); its files are unreadable while it is locked"])
                }
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        // The runtime refuses inference unless the app is the one on screen, so
        // a trial started while the person is in another app is "blocked"
        // before the model runs: r7 lost all seven trials that way in seconds.
        func awaitForeground(_ purpose: String, seconds: TimeInterval) async throws {
            let deadline = Date().addingTimeInterval(seconds)
            var announced = false
            while UIApplication.shared.applicationState != .active || !UIApplication.shared.isProtectedDataAvailable {
                if !announced { stage("waiting-for-foreground \(purpose)"); announced = true }
                if Date() >= deadline {
                    throw NSError(domain: "MobileEval", code: 12, userInfo: [NSLocalizedDescriptionKey: "Bring Gezel back to the screen to \(purpose); on-device AI only runs in the foreground"])
                }
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        try await awaitUnlocked("start the eval", seconds: 600)
        stage("waiting-initial-app")
        try await waitForApp()
        stage("initial-app-ready")
        let appURL = try XCTUnwrap(view.url)
        let plugin = try XCTUnwrap(host?.bridge?.plugin(withName: "GezelMobile"))
        // Like Android's test-only reflection barrier, this waits for every
        // native write queued before the old WebView was unloaded. No app hook.
        let storageQueue = try XCTUnwrap(Mirror(reflecting: plugin).children
            .first(where: { $0.label == "storageQueue" })?.value as? DispatchQueue)
        func storageFence() async {
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                storageQueue.async { continuation.resume() }
            }
        }
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let root = support.appendingPathComponent("Gezel", isDirectory: true)
        // An operator who has looked inside a stale backup names it to discard
        // it. Nothing is discarded on its own: the backup exists so a killed
        // run cannot lose the person's product. devicectl cannot delete files.
        // A stopped run's backup holds the person's own product; naming it
        // restores it, verified against its snapshot, before this run begins.
        let recovering = env["GEZEL_EVAL_RECOVER_BACKUP"]
        if let named = recovering,
           !fm.fileExists(atPath: root.appendingPathComponent(named).appendingPathComponent("snapshot.json").path) {
            throw NSError(domain: "MobileEval", code: 10, userInfo: [NSLocalizedDescriptionKey: "\(named) is not an eval backup on this device"])
        }
        if let named = env["GEZEL_EVAL_DISCARD_BACKUP"] {
            guard named.range(of: "^product-eval-backup-[0-9A-F-]{36}$", options: .regularExpression) != nil,
                  fm.fileExists(atPath: root.appendingPathComponent(named).appendingPathComponent("snapshot.json").path) else {
                throw NSError(domain: "MobileEval", code: 10, userInfo: [NSLocalizedDescriptionKey: "\(named) is not an eval backup on this device"])
            }
            try fm.removeItem(at: root.appendingPathComponent(named, isDirectory: true))
        }
        let unresolved = try fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
            .first { ($0.lastPathComponent.hasPrefix("product-eval-backup-") || $0.lastPathComponent.hasPrefix("product-smoke-backup-")) && $0.lastPathComponent != recovering }
        guard unresolved == nil else {
            throw NSError(domain: "MobileEval", code: 8, userInfo: [NSLocalizedDescriptionKey: "Recover the preserved product backup before another eval: \(unresolved!.path)"])
        }
        let product = root.appendingPathComponent("product", isDirectory: true)
        let documents = try fm.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let output = documents.appendingPathComponent("mobile-evals", isDirectory: true)
        try fm.createDirectory(at: output, withIntermediateDirectories: true)
        let runId = env["GEZEL_EVAL_RUN_ID"] ?? "ios-\(Int(Date().timeIntervalSince1970))"
        guard runId.range(of: "^[A-Za-z0-9_-]{1,100}$", options: .regularExpression) != nil else {
            throw NSError(domain: "MobileEval", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid run id"])
        }
        let reportURL = output.appendingPathComponent("\(runId).json")
        print("MOBILE_EVAL_REPORT \(reportURL.path)")
        func recordRestoration(_ receipt: [String: Any]) throws {
            let bytes = try JSONSerialization.data(withJSONObject: receipt, options: [.prettyPrinted, .sortedKeys])
            let receiptURL = output.appendingPathComponent("\(runId).restoration.json")
            try bytes.write(to: receiptURL, options: .atomic)
            if fm.fileExists(atPath: reportURL.path) {
                var report = try JSONSerialization.jsonObject(with: Data(contentsOf: reportURL)) as? [String: Any] ?? [:]
                report["nativeRestoration"] = receipt
                try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: reportURL, options: .atomic)
            }
            let attachment = XCTAttachment(data: bytes, uniformTypeIdentifier: "public.json")
            attachment.name = "\(runId)-native-restoration.json"
            attachment.lifetime = .keepAlways
            self.add(attachment)
            print("MOBILE_EVAL_RESTORATION \(receiptURL.path)")
        }
        let appNavigationDelegate = view.navigationDelegate
        func unloadProduct() async throws {
            if (try? await view.evaluateJavaScript("!window.__GEZEL__ && document.readyState === 'complete'")) as? Bool == true {
                await storageFence()
                return
            }
            _ = try await runAsync("const p=window.Capacitor.Plugins.GezelMobile; await p.releaseModel(); await p.listProductFiles({path:''}); return true;")
            // The production delegate rejects about:blank. Only XCTest temporarily
            // clears it to unload all product JavaScript before resetting test files.
            view.navigationDelegate = nil
            _ = try await view.evaluateJavaScript("window.__gezelEvalReloading=true")
            view.loadHTMLString("", baseURL: nil)
            for _ in 0..<100 {
                if (try? await view.evaluateJavaScript("!window.__GEZEL__ && document.readyState === 'complete'")) as? Bool == true {
                    await storageFence()
                    return
                }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            view.navigationDelegate = appNavigationDelegate
            throw NSError(domain: "MobileEval", code: 6, userInfo: [NSLocalizedDescriptionKey: "Old product page did not unload"])
        }
        stage("isolating-product")
        try await unloadProduct()
        if let named = recovering {
            let receipt = try EvalDataPreservation.recover(root: root, named: named).restoreAndVerify()
            stage("recovered-backup \(named) files=\(receipt.productFiles) inventory=\(receipt.modelInventoryFiles)")
        }
        // Preservation covers the app-owned tree only. With iCloud attached,
        // trials would write test projects into the person's real Gezel folder,
        // so the eval runs without it and the reloaded product sees one tree.
        let mobileStore = Mirror(reflecting: plugin).children.first(where: { $0.label == "store" })?.value as? MobileStore
        let iCloudWork = mobileStore?.workFiles
        mobileStore?.workFiles = nil
        addTeardownBlock { mobileStore?.workFiles = iCloudWork }
        let preservation = try EvalDataPreservation.begin(root: root)
        // Preservation restores inventory bytes, not model files, so a model
        // this run published is deleted here once the product has released it.
        var importedModel: URL?
        addTeardownBlock { @MainActor in
            do {
                // A failed native drain is not permission to replace live files.
                try await unloadProduct()
                try await awaitUnlocked("restore the original product", seconds: 1800)
                if let importedModel { try? fm.removeItem(at: importedModel) }
                view.stopLoading()
                view.configuration.userContentController.removeAllScriptMessageHandlers()
                let verified = try preservation.restoreAndVerify()
                let receipt = try JSONSerialization.jsonObject(with: JSONEncoder().encode(verified)) as? [String: Any] ?? [:]
                try recordRestoration(receipt)
                XCTAssertTrue(verified.passed, "Original product bytes and model inventory must be restored")
            } catch {
                try? recordRestoration(["passed": false, "error": String(describing: error), "backupPath": preservation.backup.path])
                throw error
            }
        }
        if env["GEZEL_EVAL_PROVIDER"] == "llama-cpp", let staged = env["GEZEL_EVAL_MODEL_FILE"] {
            stage("publishing-staged-model")
            importedModel = try Self.publishStagedCatalogModel(
                named: staged, runId: runId, root: root,
                source: env["GEZEL_EVAL_MODEL_SOURCE"], name: env["GEZEL_EVAL_MODEL_NAME"])
        }
        view.navigationDelegate = appNavigationDelegate
        view.load(URLRequest(url: appURL))
        try await waitForApp()
        stage("isolated-app-ready")
        let sourceURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "mobile-product-eval", withExtension: "js"))
        let clockURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "mobile-eval-clock", withExtension: "js"))
        let source = try String(contentsOf: clockURL, encoding: .utf8) + "\n" + String(contentsOf: sourceURL, encoding: .utf8)
        let sourceHash = SHA256.hash(data: Data(source.utf8)).map { String(format: "%02x", $0) }.joined()
        print("MOBILE_EVAL_HARNESS \(sourceHash) \(sourceURL.path)")
        let productIndexURL = try XCTUnwrap(Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "public"))
        let productIndexHash = SHA256.hash(data: try Data(contentsOf: productIndexURL)).map { String(format: "%02x", $0) }.joined()

        var options: [String: Any] = [
            "runId": runId,
            "provider": env["GEZEL_EVAL_PROVIDER"] ?? "apple-foundation-models",
            "trialTimeoutMs": Int(env["GEZEL_EVAL_TRIAL_TIMEOUT_MS"] ?? "1200000") ?? 1200000,
            "identity": ["os": UIDevice.current.systemName, "osVersion": UIDevice.current.systemVersion,
                         "device": UIDevice.current.model, "appVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
                         "build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown",
                         "nativeHarness": "XCTest packaged WKWebView", "harnessSourceSha256": sourceHash, "productIndexSha256": productIndexHash,
                         "modelSourceSha256": env["GEZEL_EVAL_MODEL_SHA256"] ?? "unavailable"],
        ]
        if let raw = env["GEZEL_EVAL_CONTEXT"], let value = Int(raw) { options["contextSize"] = value }
        if let raw = env["GEZEL_EVAL_MAX_TOKENS"], let value = Int(raw) { options["maxTokens"] = value }
        let fixturesURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "canonical-fixtures", withExtension: "json"))
        options["canonicalFixtures"] = try JSONSerialization.jsonObject(with: Data(contentsOf: fixturesURL))
        if let selected = env["GEZEL_EVAL_SCENARIOS"], !selected.isEmpty { options["scenarios"] = selected.split(separator: ",").map(String.init) }
        _ = try await view.evaluateJavaScript(source)
        stage("harness-injected")
        var contracts: [String: Any] = ["passed": false]
        do {
            stage("preparing-contracts")
            // Longer than the phase's own waits (a 30 s task wait and up to 60 s per
            // settle), so a stall fails the named contract with its evidence instead
            // of this budget. It ran 75-97 s on CI and once passed 180 s.
            contracts = try await runAsync("return await window.__gezelMobileEval.prepareContracts();", seconds: 600) as? [String: Any] ?? contracts
            stage("contracts-prepared-reloading")
            _ = try await view.evaluateJavaScript("window.__gezelEvalReloading=true")
            view.reload()
            try await waitForApp()
            _ = try await view.evaluateJavaScript(source)
            stage("checking-contract-ui")
            let encoded = String(decoding: try JSONSerialization.data(withJSONObject: contracts), as: UTF8.self)
            contracts = try await runAsync("return await window.__gezelMobileEval.finishContracts(\(encoded));") as? [String: Any] ?? contracts
        } catch { contracts["error"] = String(describing: error); contracts["passed"] = false }
        stage("contracts-complete")
        var reports: [[String: Any]] = []
        func persist(_ phases: [[String: Any]], complete: Bool = false) async throws -> [String: Any] {
            let merged = try await view.callAsyncJavaScript("return window.__gezelMobileEval.mergeReports(reports,complete);", arguments: ["reports": phases, "complete": complete], in: nil, contentWorld: .page) as? [String: Any] ?? [:]
            try JSONSerialization.data(withJSONObject: merged, options: [.prettyPrinted, .sortedKeys]).write(to: reportURL, options: .atomic)
            return merged
        }
        func runPhase(_ phaseOptions: [String: Any]) async throws {
            _ = try await view.callAsyncJavaScript("window.__gezelMobileEval.run(options).catch(error=>{window.__gezelMobileEvalError=String(error.message||error)+'\\n'+String(error.stack||'')}); return true;", arguments: ["options": phaseOptions], in: nil, contentWorld: .page)
            var lastRevision = -1
            var report: [String: Any] = [:]
            _ = try await view.evaluateJavaScript("window.__gezelMobileEvalClock.startSuspendMonitor();window.__gezelEvalOuterBudget=new window.__gezelMobileEvalClock.AwakeBudget(8*3600000);true")
            while (try await view.evaluateJavaScript("window.__gezelEvalOuterBudget.expired()")) as? Bool == false {
                let state = try await view.evaluateJavaScript("({revision:window.__gezelMobileEvalReport?.revision??-1,complete:window.__gezelMobileEvalReport?.complete??false,error:window.__gezelMobileEvalError??null})") as? [String: Any] ?? [:]
                if let error = state["error"] as? String { throw NSError(domain: "MobileEval", code: 3, userInfo: [NSLocalizedDescriptionKey: error]) }
                let revision = state["revision"] as? Int ?? -1
                if revision != lastRevision {
                    report = try await view.evaluateJavaScript("JSON.parse(JSON.stringify(window.__gezelMobileEvalReport))") as? [String: Any] ?? [:]
                    _ = try await persist(reports + [report])
                    lastRevision = revision
                }
                let receiptURL = URL(fileURLWithPath: reportURL.path + ".receipt.json")
                // A physical device receives this file through devicectl, which
                // may land it non-atomically; an unreadable copy is read next poll.
                if let receiptData = try? Data(contentsOf: receiptURL),
                   let receipt = try? JSONSerialization.jsonObject(with: receiptData) {
                    _ = try await view.callAsyncJavaScript("window.__gezelMobileEvalGradeReceipt=receipt;return true;", arguments: ["receipt": receipt], in: nil, contentWorld: .page)
                }
                if state["complete"] as? Bool == true { break }
                try await Task.sleep(nanoseconds: 500_000_000)
            }
            guard report["complete"] as? Bool == true else {
                throw NSError(domain: "MobileEval", code: 7, userInfo: [NSLocalizedDescriptionKey: "Eval deadline exceeded; partial report retained at \(reportURL.path)"])
            }
            _ = try await view.evaluateJavaScript("window.__gezelEvalReloading=true")
            view.reload()
            try await waitForApp()
            _ = try await view.evaluateJavaScript(source)
            let encoded = String(decoding: try JSONSerialization.data(withJSONObject: report), as: UTF8.self)
            report["reopen"] = try await runAsync("return await window.__gezelMobileEval.verifyReopen(\(encoded));")
            reports.append(report)
            _ = try await persist(reports)
        }
        func resetProduct() async throws {
            try await unloadProduct()
            try fm.removeItem(at: product)
            try fm.createDirectory(at: product, withIntermediateDirectories: true)
            view.navigationDelegate = appNavigationDelegate
            view.load(URLRequest(url: appURL))
            try await waitForApp()
            _ = try await view.evaluateJavaScript(source)
        }
        var contractOptions = options
        contractOptions["contracts"] = contracts
        contractOptions["contractsOnly"] = true
        contractOptions["scenarios"] = [String]()
        try await runPhase(contractOptions)
        try await resetProduct()
        let isolation = try await runAsync("return await window.__gezelMobileEval.verifyFreshProduct();") as? [String: Any] ?? ["passed": false]
        var savedContracts = reports[0]["contracts"] as? [String: Any] ?? [:]
        var assertions = savedContracts["assertions"] as? [[String: Any]] ?? []
        assertions.append(isolation)
        savedContracts["assertions"] = assertions
        savedContracts["passed"] = savedContracts["passed"] as? Bool == true && isolation["passed"] as? Bool == true
        reports[0]["contracts"] = savedContracts
        if env["GEZEL_EVAL_CONTRACTS_ONLY"] != "1" {
            let fixtures = options["canonicalFixtures"] as? [[String: Any]] ?? []
            let defaults = (try await view.evaluateJavaScript("window.__gezelMobileEval.scenarios") as? [String] ?? []) + fixtures.compactMap { $0["id"] as? String }
            let cooldownMs = Int(env["GEZEL_EVAL_COOLDOWN_MS"] ?? "0") ?? 0
            for scenario in options["scenarios"] as? [String] ?? defaults {
                // A phone that locks mid-reply cancels the reply, which says
                // nothing about the model, so that trial runs again.
                let attempts = 3
                for attempt in 1...attempts {
                    try await Self.coolDown(maxMs: cooldownMs, stage: stage)
                    try await awaitForeground("run \(scenario)", seconds: 1800)
                    stage("isolated-trial \(scenario) appState=\(UIApplication.shared.applicationState.rawValue)")
                    let locksBefore = screen.locks
                    let reportsBefore = reports.count
                    do {
                        try await resetProduct()
                        var phaseOptions = options
                        phaseOptions["scenarios"] = [scenario]
                        try await runPhase(phaseOptions)
                    } catch {
                        guard screen.locks > locksBefore, attempt < attempts else { throw error }
                    }
                    let trials = reports.dropFirst(reportsBefore).flatMap { $0["trials"] as? [[String: Any]] ?? [] }
                    let finished = !trials.isEmpty && trials.allSatisfy { ["pass", "ungraded"].contains($0["status"] as? String ?? "") }
                    if finished || screen.locks == locksBefore || attempt == attempts { break }
                    reports.removeSubrange(reportsBefore...)
                    stage("interrupted-by-lock \(scenario) attempt=\(attempt); running it again")
                }
            }
        }
        let report = try await persist(reports, complete: true)
        let bytes = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
        try bytes.write(to: reportURL, options: .atomic)
        let attachment = XCTAttachment(data: bytes, uniformTypeIdentifier: "public.json")
        attachment.name = "\(runId)-mobile-product-eval.json"
        attachment.lifetime = .keepAlways
        add(attachment)
        print("MOBILE_EVAL_REPORT \(reportURL.path)")
        XCTAssertEqual((report["reopen"] as? [String: Any])?["passed"] as? Bool, true, "Saved artifacts and sessions must survive every isolated trial reload")
        XCTAssertEqual((report["contracts"] as? [String: Any])?["passed"] as? Bool, true, "Authored scripts and shared question UI contracts must pass")
        let failures = (report["trials"] as? [[String: Any]] ?? []).filter { !["pass", "ungraded"].contains($0["status"] as? String ?? "") }
        XCTAssertTrue(failures.isEmpty, "Quality failures are retained, never skipped: \(failures.map { $0["id"] as? String ?? "unknown" }.joined(separator: ", "))")
    }

    /// A catalog GGUF the launcher staged in Caches is published the way its
    /// download publishes it, so the product runs it with its catalog tuning,
    /// as a person who downloaded it does. Mirrors the Android eval test.
    private static func publishStagedCatalogModel(named staged: String, runId: String, root: URL, source: String?, name: String?) throws -> URL {
        func fail(_ message: String) -> NSError { NSError(domain: "MobileEval", code: 9, userInfo: [NSLocalizedDescriptionKey: message]) }
        guard staged == "mobile-eval-\(runId).gguf" else { throw fail("Only the eval-owned staged model may be published") }
        guard let sourceData = source.flatMap({ Data(base64Encoded: $0) }),
              let nameData = name.flatMap({ Data(base64Encoded: $0) }) else { throw fail("A staged model needs its catalog identity") }
        let identity = try JSONDecoder().decode(MobileModelSource.self, from: sourceData)
        let fm = FileManager.default
        let caches = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        // devicectl can copy files in but cannot delete them, so a run that
        // died before publishing leaves its staged GGUF for the next run to sweep.
        for stale in try fm.contentsOfDirectory(at: caches, includingPropertiesForKeys: nil)
        where stale.lastPathComponent.hasPrefix("mobile-eval-") && stale.pathExtension == "gguf" && stale.lastPathComponent != staged {
            try? fm.removeItem(at: stale)
        }
        let file = caches.appendingPathComponent(staged)
        let handle = try FileHandle(forReadingFrom: file)
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 8 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        try handle.close()
        guard hasher.finalize().map({ String(format: "%02x", $0) }).joined() == identity.sha256 else {
            throw fail("The staged GGUF must be the catalog's file")
        }
        let store = try MobileModelStore(root: root, recoverModels: false)
        let id = UUID().uuidString.lowercased()
        let folder = try store.downloadsDirectory().appendingPathComponent(id, isDirectory: true)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: folder) }
        let partial = folder.appendingPathComponent("model.part")
        try fm.moveItem(at: file, to: partial)
        _ = try store.publishDownloadedModel(id: id, name: String(decoding: nameData, as: UTF8.self), source: identity, file: partial)
        _ = try store.selectModel(id: id)
        return try store.downloadModelURL(id: id)
    }

    /// iOS reports only a four-step thermal state, and the runtime refuses
    /// inference at .serious and aborts a turn that reaches it. So a trial
    /// starts only at .nominal: on a charging iPhone 14 Pro Max the first trial
    /// reached .serious inside its first generation and every later trial was
    /// refused (2026-09-30).
    @MainActor
    private static func coolDown(maxMs: Int, stage: (String) -> Void) async throws {
        guard maxMs > 0 else { return }
        let started = Date()
        while ProcessInfo.processInfo.thermalState != .nominal,
              Date().timeIntervalSince(started) * 1000 < Double(maxMs) {
            try await Task.sleep(nanoseconds: 15_000_000_000)
        }
        stage("cooldown waitedMs=\(Int(Date().timeIntervalSince(started) * 1000)) thermalState=\(ProcessInfo.processInfo.thermalState.rawValue)")
    }
}
