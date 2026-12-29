package com.bendyline.gezel.capacitor;

import android.content.Context;
import android.util.AtomicFile;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.CancellationException;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Downloaded model files in app-private, no-backup storage (speech models and
 * knowledge catalogs, each in its own store): one folder per model,
 * declared files only, each verified against its SHA-256 before the model
 * counts as installed. JavaScript names models and files; it never supplies
 * paths, and every path is checked to stay inside the store.
 *
 * An app may also ship models in its assets ({@link Shipped}), laid out the
 * same way with the same marker. The engines open files by path, which an asset
 * has not, so each shipped file is unpacked beside the store when first used and
 * checked against the marker's SHA-256 as it is copied.
 */
final class SpeechModels {
    static final class Failure extends IOException {
        final String code;
        Failure(String code, String message) { super(message); this.code = code; }
    }
    interface Progress { void update(long received, long total); }
    /** The app's read-only models: paths are {@code <model>/<file>}; a missing one throws FileNotFoundException. */
    interface Shipped {
        InputStream open(String path) throws IOException;
        String[] models() throws IOException;
    }

    private static final Pattern ID = Pattern.compile("[a-z0-9][a-z0-9._-]{0,63}");
    private static final Pattern SEGMENT = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,127}");
    private static final Pattern SHA256 = Pattern.compile("[0-9a-f]{64}");
    private static final String MARKER = "installed.json";
    private final File root, unpacked;
    private final long maxFile;
    private final Shipped shipped;
    private volatile boolean cancelled;
    private volatile HttpURLConnection connection;

    /** {@code assets}: the assets folder of the models the app ships, or null. */
    SpeechModels(Context context, String assets) {
        this(new File(context.getNoBackupFilesDir(), "gezel-speech/models"), 1L << 30, assets == null ? null : new Shipped() {
            @Override public InputStream open(String path) throws IOException { return context.getAssets().open(assets + "/" + path); }
            @Override public String[] models() throws IOException { return context.getAssets().list(assets); }
        });
    }
    SpeechModels(File root, long maxFile) { this(root, maxFile, null); }
    SpeechModels(File root, long maxFile, Shipped shipped) {
        this.root = root; this.maxFile = maxFile; this.shipped = shipped;
        unpacked = new File(root.getPath() + "-unpacked");
    }
    File root() { return root; }

    static String id(String value) throws IOException {
        if (value == null || !ID.matcher(value).matches()) throw new Failure("invalid-input", "Invalid speech model");
        return value;
    }
    static String name(String value) throws IOException {
        if (value == null || value.length() > 256) throw new Failure("invalid-input", "Invalid speech model file");
        String[] parts = value.split("/", -1);
        if (parts.length > 3) throw new Failure("invalid-input", "Invalid speech model file");
        for (String part : parts) if (!SEGMENT.matcher(part).matches() || part.endsWith(".part")) throw new Failure("invalid-input", "Invalid speech model file");
        return value;
    }
    private File inside(File folder, String relative) throws IOException {
        File file = new File(folder, relative);
        if (!file.getCanonicalPath().startsWith(folder.getCanonicalPath() + File.separator)) throw new Failure("invalid-input", "Invalid speech model file");
        return file;
    }
    private File folder(String model) throws IOException {
        File folder = new File(root, id(model));
        if (Files.isSymbolicLink(folder.toPath())) throw new Failure("failed", "Invalid speech model storage");
        return folder;
    }
    /** A marker's files: SHA-256 by name. */
    private static Map<String, String> read(InputStream input) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int read; (read = input.read(buffer)) > 0;) {
            bytes.write(buffer, 0, read);
            if (bytes.size() > 64 * 1024) throw new IOException("Speech model record exceeds its limit");
        }
        JSONObject files = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8)).getJSONObject("files");
        Map<String, String> result = new TreeMap<>();
        for (Iterator<String> names = files.keys(); names.hasNext();) { String name = names.next(); result.put(name(name), files.getString(name)); }
        return result;
    }
    private static Map<String, String> read(File marker) throws Exception {
        if (!marker.isFile()) return null;
        try (InputStream input = new AtomicFile(marker).openRead()) { return read(input); }
    }
    private static void write(File file, Map<String, String> files) throws Exception {
        AtomicFile marker = new AtomicFile(file);
        FileOutputStream output = null;
        try {
            output = marker.startWrite();
            output.write(new JSONObject().put("files", new JSONObject(files)).toString().getBytes(StandardCharsets.UTF_8));
            marker.finishWrite(output);
        } catch (Exception error) { marker.failWrite(output); throw error; }
    }
    /** Installed files by name, or null when the model is not installed. */
    private Map<String, String> installed(String model) throws Exception { return read(new File(folder(model), MARKER)); }
    /** The files the app ships for a model, or null. */
    private Map<String, String> shipped(String model) throws Exception {
        if (shipped == null) return null;
        try (InputStream input = shipped.open(id(model) + "/" + MARKER)) { return read(input); }
        catch (FileNotFoundException absent) { return null; }
    }
    /** A shipped file as a path: unpacked once, and again when an app update ships different bytes. */
    private File unpack(String model, String relative, Map<String, String> files) throws Exception {
        File folder = new File(unpacked, model), marker = new File(folder, MARKER), target = inside(folder, relative);
        Map<String, String> copied = read(marker);
        if (copied == null) copied = new TreeMap<>();
        String sha = files.get(relative);
        if (sha.equals(copied.get(relative)) && target.isFile()) return target;
        File parent = target.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new Failure("storage", "Cannot create speech model storage");
        // What an update no longer ships goes first, so two versions never share the disk.
        for (Iterator<Map.Entry<String, String>> old = copied.entrySet().iterator(); old.hasNext();) {
            Map.Entry<String, String> entry = old.next();
            if (entry.getValue().equals(files.get(entry.getKey()))) continue;
            Files.deleteIfExists(inside(folder, entry.getKey()).toPath());
            old.remove();
        }
        write(marker, copied);
        File partial = new File(target.getPath() + ".part");
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = shipped.open(model + "/" + relative); FileOutputStream output = new FileOutputStream(partial)) {
            if (folder.getUsableSpace() < input.available() + 64L * 1024 * 1024) throw new Failure("storage", "Not enough storage for this speech model");
            byte[] buffer = new byte[1 << 20];
            for (int read; (read = input.read(buffer)) > 0;) { output.write(buffer, 0, read); digest.update(buffer, 0, read); }
            output.getFD().sync();
        } catch (IOException error) { Files.deleteIfExists(partial.toPath()); throw error; }
        if (!sha.equals(hex(digest))) {
            Files.deleteIfExists(partial.toPath());
            throw new Failure("verification", "The speech model in this app is damaged. Reinstall the app.");
        }
        Files.deleteIfExists(target.toPath());
        if (!partial.renameTo(target)) throw new Failure("storage", "Cannot save the speech model");
        copied.put(relative, sha);
        write(marker, copied);
        return target;
    }
    /** A verified file of a model the app ships or has installed. */
    synchronized File file(String model, String relative) throws Exception {
        Map<String, String> own = shipped(model);
        if (own != null && own.containsKey(name(relative))) return unpack(model, relative, own);
        Map<String, String> files = installed(model);
        if (files == null) throw new Failure("model-missing", "Download this speech model first");
        if (!files.containsKey(name(relative))) throw new Failure("invalid-input", "This file is not part of the installed model");
        File file = inside(folder(model), relative);
        if (!file.isFile()) throw new Failure("model-missing", "The speech model is incomplete; download it again");
        return file;
    }
    synchronized JSONArray list() throws Exception {
        Set<String> ids = new TreeSet<>();
        if (shipped != null) Collections.addAll(ids, shipped.models());
        File[] folders = root.listFiles(File::isDirectory);
        if (folders != null) for (File folder : folders) ids.add(folder.getName());
        JSONArray models = new JSONArray();
        for (String id : ids) {
            if (!ID.matcher(id).matches()) continue;
            Set<String> names = new TreeSet<>();
            Map<String, String> own = shipped(id), files = installed(id);
            if (own != null) names.addAll(own.keySet());
            if (files != null) names.addAll(files.keySet());
            if (!names.isEmpty()) models.put(new JSONObject().put("id", id).put("files", new JSONArray(names)));
        }
        return models;
    }
    /** Deletes a download, and the unpacked copy of a shipped model (which the next use unpacks again). */
    synchronized void remove(String model) throws Exception {
        File folder = folder(model), copy = new File(unpacked, model);
        if (folder.exists()) delete(folder);
        if (copy.exists()) delete(copy);
    }
    private static void delete(File file) throws IOException {
        if (file.isDirectory() && !Files.isSymbolicLink(file.toPath())) for (File child : Objects.requireNonNull(file.listFiles())) delete(child);
        Files.deleteIfExists(file.toPath());
    }
    void cancel() { cancelled = true; HttpURLConnection current = connection; if (current != null) current.disconnect(); }

    /**
     * Download and verify every file, resuming any partial file from where it
     * stopped. A file that fails verification is deleted so the next attempt
     * starts clean. Runs on the caller's thread; {@link #cancel()} stops it.
     */
    void install(String model, JSONArray specs, Progress progress) throws Exception {
        cancelled = false;
        File folder = folder(model);
        long total = 0;
        List<JSONObject> files = new ArrayList<>();
        Map<String, String> expected = new TreeMap<>();
        if (specs == null || specs.length() == 0 || specs.length() > 64) throw new Failure("invalid-input", "Invalid speech model files");
        for (int i = 0; i < specs.length(); i++) {
            JSONObject spec = specs.getJSONObject(i);
            String name = name(spec.getString("name")), sha = spec.getString("sha256"), url = spec.getString("url");
            long size = spec.getLong("size");
            if (!SHA256.matcher(sha).matches() || size < 1 || size > maxFile || !url.startsWith("https://huggingface.co/") || expected.put(name, sha) != null)
                throw new Failure("invalid-input", "Invalid speech model files");
            files.add(spec);
            total += size;
        }
        final long all = total;
        synchronized (this) {
            if (!folder.isDirectory() && !folder.mkdirs()) throw new Failure("storage", "Cannot create speech model storage");
            Files.deleteIfExists(new File(folder, MARKER).toPath());
        }
        long missing = 0;
        for (JSONObject spec : files) {
            File target = inside(folder, spec.getString("name")), partial = new File(target.getPath() + ".part");
            missing += spec.getLong("size") - (target.isFile() ? target.length() : partial.isFile() ? partial.length() : 0);
        }
        if (folder.getUsableSpace() < missing + 64L * 1024 * 1024) throw new Failure("storage", "Not enough storage for this speech model");
        long done = 0;
        for (JSONObject spec : files) {
            String name = spec.getString("name"), sha = spec.getString("sha256");
            long size = spec.getLong("size");
            File target = inside(folder, name), partial = new File(target.getPath() + ".part");
            File parent = target.getParentFile();
            if (parent != null && !parent.isDirectory() && !parent.mkdirs()) throw new Failure("storage", "Cannot create speech model storage");
            if (!(target.isFile() && target.length() == size && sha.equals(digest(target)))) {
                Files.deleteIfExists(target.toPath());
                final long before = done;
                transfer(new URL(spec.getString("url")), partial, size, received -> progress.update(before + received, all));
                if (cancelled) throw new CancellationException();
                if (!sha.equals(digest(partial))) {
                    Files.deleteIfExists(partial.toPath());
                    throw new Failure("verification", "The downloaded speech model was damaged, so it was not installed");
                }
                if (!partial.renameTo(target)) throw new Failure("storage", "Cannot save the speech model");
            }
            done += size;
            progress.update(done, all);
        }
        synchronized (this) { write(new File(folder, MARKER), expected); }
    }
    private interface Received { void update(long received); }
    private void transfer(URL url, File partial, long size, Received progress) throws Exception {
        long have = partial.isFile() ? partial.length() : 0;
        if (have > size) { Files.deleteIfExists(partial.toPath()); have = 0; }
        if (have == size) return;
        HttpURLConnection http = (HttpURLConnection) url.openConnection();
        connection = http;
        try {
            if (cancelled) throw new CancellationException();
            http.setConnectTimeout(30_000);
            http.setReadTimeout(60_000);
            http.setRequestProperty("Accept-Encoding", "identity");
            if (have > 0) http.setRequestProperty("Range", "bytes=" + have + "-");
            int status;
            try { status = http.getResponseCode(); }
            catch (IOException error) { if (cancelled) throw new CancellationException(); throw new Failure("interrupted", error.getMessage() == null ? "The connection failed" : error.getMessage()); }
            boolean append = status == 206 && have > 0;
            if (status != 200 && !append) {
                if (status == 416) { Files.deleteIfExists(partial.toPath()); throw new Failure("interrupted", "The download must restart"); }
                throw new Failure(status == 408 || status == 429 || status >= 500 ? "interrupted" : "failed", "Speech model download failed (HTTP " + status + ")");
            }
            if (!append) have = 0;
            byte[] buffer = new byte[1 << 20];
            long last = 0;
            try (InputStream input = http.getInputStream(); FileOutputStream output = new FileOutputStream(partial, append)) {
                for (int read; (read = input.read(buffer)) > 0;) {
                    if (cancelled) throw new CancellationException();
                    have += read;
                    if (have > size) throw new Failure("verification", "The speech model is larger than expected");
                    output.write(buffer, 0, read);
                    long now = System.nanoTime();
                    if (now - last > 250_000_000L) { last = now; progress.update(have); }
                }
                output.getFD().sync();
            } catch (IOException error) {
                if (cancelled) throw new CancellationException();
                if (error instanceof Failure) throw error;
                throw new Failure("interrupted", error.getMessage() == null ? "The download stopped" : error.getMessage());
            }
            if (have != size) throw new Failure("interrupted", "The download ended early");
            progress.update(have);
        } finally {
            connection = null;
            http.disconnect();
        }
    }
    private static String digest(File file) throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[1 << 20];
        try (InputStream input = new FileInputStream(file)) { for (int read; (read = input.read(buffer)) > 0;) sha.update(buffer, 0, read); }
        return hex(sha);
    }
    private static String hex(MessageDigest sha) {
        StringBuilder hex = new StringBuilder();
        for (byte value : sha.digest()) hex.append(String.format("%02x", value));
        return hex.toString();
    }
}
