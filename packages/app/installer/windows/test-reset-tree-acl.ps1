# -Launcher is the compiled gezel-acl.exe (scripts/build-installer-security.cjs);
# the elevated section drives it exactly as the installer does.
param(
    [Parameter(Mandatory = $true)][string]$Scratch,
    [Parameter(Mandatory = $true)][string]$Launcher
)
$ErrorActionPreference = 'Stop'
# The helper reports paths in Path.GetFullPath form, which expands 8.3 names
# under .NET Framework; the CI runner's TEMP is C:\Users\RUNNER~1\..., so the
# observers' path comparisons must use the same form or they never match.
$Scratch = [System.IO.Path]::GetFullPath($Scratch)
$env:PSModulePath = $PSHOME + '\Modules'
Add-Type -Path (Join-Path $PSScriptRoot 'ResetTreeAcl.cs'), (Join-Path $PSScriptRoot 'RemoveTree.cs')
$testOwner = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Assert($condition, [string]$message) {
    if (!$condition) { throw $message }
}
function AclText([string]$path) {
    (Get-Acl -LiteralPath $path).Sddl
}
function Fixture([string]$name) {
    $testRoot = Join-Path $Scratch $name
    New-Item -ItemType Directory -Path $testRoot | Out-Null
    $acl = Get-Acl -LiteralPath $testRoot
    $sid = New-Object System.Security.Principal.SecurityIdentifier($testOwner)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $testRoot -AclObject $acl
    return $testRoot
}
function Repair([string]$path, [Action[string,string]]$observe = $null) {
    [Gezel.Installer.ResetTreeAcl]::Run($path, $testOwner, $observe)
}
# Runs the compiled helper and keeps its exit code and both streams. Windows
# PowerShell turns redirected stderr into error records, which 'Stop' throws.
function Launch {
    $ErrorActionPreference = 'Continue'
    $text = (& $Launcher @args 2>&1 | ForEach-Object { "$_" }) -join "`n"
    [pscustomobject]@{ Code = $LASTEXITCODE; Text = $text }
}
$outside = Fixture 'outside'
$marker = Join-Path $outside 'marker.txt'
Set-Content -LiteralPath $marker -Value 'outside data'
New-Item -ItemType Directory -Path (Join-Path $outside 'nested') | Out-Null
$outsideAcl = AclText $outside
$markerAcl = AclText $marker

# The old preflight/recursive-command race: replace an enumerated ordinary
# directory before the helper opens it. Only the link itself may be repaired.
$beforeOpen = Fixture 'before-open'
$swap = Join-Path $beforeOpen 'swap'
New-Item -ItemType Directory -Path $swap | Out-Null
$script:swapped = $false
$count = Repair $beforeOpen {
    param($stage, $path)
    if ($stage -eq 'enumerated' -and $path -eq $swap -and !$script:swapped) {
        [System.IO.Directory]::Delete($swap)
        New-Item -ItemType Junction -Path $swap -Target $outside | Out-Null
        $script:swapped = $true
    }
}
Assert $script:swapped 'The deterministic replacement did not run'
Assert ($count -eq 2) 'The repair traversed the junction'
Assert ((AclText $outside) -eq $outsideAcl) 'Outside directory ACL changed'
Assert ((AclText $marker) -eq $markerAcl) 'Outside file ACL changed'
Assert ((Get-Content -LiteralPath $marker).Trim() -eq 'outside data') 'Outside bytes changed'

# Once a handle is acquired, replacement must fail until its visit ends.
$afterOpen = Fixture 'after-open'
$pinned = Join-Path $afterOpen 'pinned'
New-Item -ItemType Directory -Path $pinned | Out-Null
Set-Content -LiteralPath (Join-Path $pinned 'child.txt') -Value 'inside'
$script:renameBlocked = $false
Repair $afterOpen {
    param($stage, $path)
    if ($stage -eq 'opened' -and $path -eq $pinned) {
        try { [System.IO.Directory]::Move($pinned, (Join-Path $afterOpen 'moved')) }
        catch [System.IO.IOException] { $script:renameBlocked = $true }
    }
} | Out-Null
Assert $script:renameBlocked 'An opened directory could be replaced'

# Updating a directory must not implicitly propagate its ACL before the
# children are individually opened and checked by the helper.
$propagation = Fixture 'propagation'
$child = Join-Path $propagation 'child.txt'
Set-Content -LiteralPath $child -Value 'inside'
$childBefore = AclText $child
$script:checkedPropagation = $false
Repair $propagation {
    param($stage, $path)
    if ($stage -eq 'secured' -and $path -eq $propagation) {
        Assert ((AclText $child) -eq $childBefore) 'ACL API implicitly walked children'
        $script:checkedPropagation = $true
    }
} | Out-Null
Assert $script:checkedPropagation 'Propagation assertion did not run'
$childAfter = Get-Acl -LiteralPath $child
Assert (!$childAfter.AreAccessRulesProtected) 'Child no longer inherits boundary changes'
Assert (@($childAfter.Access | Where-Object { !$_.IsInherited }).Count -eq 0) 'Child kept explicit ACEs'

# Handle-relative traversal also avoids the MAX_PATH failure of recursive
# command-line ACL tools. Only fixture creation needs the extended path form.
$longRoot = Fixture 'long-path'
$longLeaf = $longRoot
for ($level = 0; $level -lt 6; $level++) {
    $longLeaf = $longLeaf + '\' + ('segment-' + ('x' * 55))
    [System.IO.Directory]::CreateDirectory('\\?\' + $longLeaf) | Out-Null
}
[System.IO.File]::WriteAllText('\\?\' + $longLeaf + '\leaf.txt', 'long path')
Assert ((Repair $longRoot) -eq 8) 'Long-path descendants were not all repaired'

# Internal pnpm/uv-style links and cycles survive; the real target is visited
# once at its own directory entry. Outside and dangling links are also never
# followed (the separate installer link policy decides which to retain).
$links = Fixture 'links'
$target = Join-Path $links 'versioned-runtime'
New-Item -ItemType Directory -Path $target | Out-Null
Set-Content -LiteralPath (Join-Path $target 'runtime.txt') -Value 'runtime'
New-Item -ItemType Junction -Path (Join-Path $links 'python-current') -Target $target | Out-Null
New-Item -ItemType Junction -Path (Join-Path $links 'cycle') -Target $links | Out-Null
New-Item -ItemType Junction -Path (Join-Path $links 'escape') -Target $outside | Out-Null
Assert ((Repair $links) -eq 6) 'Unexpected link traversal count'
Assert ((Get-Item -LiteralPath (Join-Path $links 'python-current')).LinkType -eq 'Junction') 'uv link lost'
Assert ((AclText $marker) -eq $markerAcl) 'Outside ACL changed through retained link'
# Publishing a boundary uses container-only icacls, without /T. Verify that
# the repaired descendants inherit it while reparse targets remain unchanged.
& icacls.exe $links /grant '*S-1-5-32-545:(OI)(CI)(RX)' /L /Q | Out-Null
Assert ($LASTEXITCODE -eq 0) 'Boundary publication failed'
$published = Get-Acl -LiteralPath (Join-Path $target 'runtime.txt')
Assert (@($published.Access | Where-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-32-545' -and $_.IsInherited }).Count -gt 0) 'Boundary permissions did not propagate'
Assert ((AclText $outside) -eq $outsideAcl) 'Boundary publication followed a junction'
Assert ((AclText $marker) -eq $markerAcl) 'Boundary publication changed an outside file'

# Root/ancestor reparse points must be refused before any ACL is changed.
$rootLink = Join-Path $Scratch 'root-link'
New-Item -ItemType Junction -Path $rootLink -Target $outside | Out-Null
foreach ($candidate in @($rootLink, (Join-Path $rootLink 'nested'))) {
    $refused = $false
    try { Repair $candidate | Out-Null } catch { $refused = $true }
    Assert $refused 'A root with a reparse component was accepted'
}
Assert ((AclText $marker) -eq $markerAcl) 'Root-link target changed'

# A file hard link aliases an outside security descriptor too.
$hard = Fixture 'hard-link'
New-Item -ItemType HardLink -Path (Join-Path $hard 'alias.txt') -Target $marker | Out-Null
$refused = $null
try { Repair $hard | Out-Null } catch { $refused = $_.Exception.ToString() }
Assert ($refused -and $refused.Contains('a name outside the tree')) "Hard-linked file was accepted: $refused"
Assert ((AclText $marker) -eq $markerAcl) 'Hard-link target ACL changed'

# The machine engine links within its own tree on purpose: the speech-model
# store and uv's cache. Names that all stay in one zone are repaired like any
# file; refusing them failed every upgrade over a downloaded speech model.
$inTree = Fixture 'hard-link-in-tree'
New-Item -ItemType Directory -Path (Join-Path $inTree 'store'), (Join-Path $inTree 'models') | Out-Null
$blob = Join-Path $inTree 'store\blob.bin'
Set-Content -LiteralPath $blob -Value 'model bytes'
$installed = Join-Path $inTree 'models\model.bin'
New-Item -ItemType HardLink -Path $installed -Target $blob | Out-Null
Assert ((Repair $inTree) -eq 5) 'An in-tree hard link was not repaired'
Assert ((AclText $installed) -eq (AclText $blob)) 'The names of one file report different ACLs'
Assert ((Get-Content -LiteralPath $installed).Trim() -eq 'model bytes') 'Linked bytes changed'

# A zone is a child every local account can write (shared) or the published
# service code. A link joining it to the private tree would hand the private
# file to that zone's grants, so it is refused before the file is changed.
function RepairZones([string]$path, [string[]]$zones) {
    [Gezel.Installer.ResetTreeAcl]::Run($path, $testOwner, $null, $null, $zones, $null)
}
$zoned = Fixture 'hard-link-zones'
New-Item -ItemType Directory -Path (Join-Path $zoned 'private'), (Join-Path $zoned 'shared') | Out-Null
$secret = Join-Path $zoned 'private\secret.txt'
Set-Content -LiteralPath $secret -Value 'private data'
New-Item -ItemType HardLink -Path (Join-Path $zoned 'shared\alias.txt') -Target $secret | Out-Null
$secretAcl = AclText $secret
$refused = $null
try { RepairZones $zoned @('shared', 'service') | Out-Null } catch { $refused = $_.Exception.ToString() }
Assert ($refused -and $refused.Contains('cross trust zones')) "A hard link across trust zones was accepted: $refused"
Assert ((AclText $secret) -eq $secretAcl) 'A cross-zone hard link changed its file before refusal'

$sharedOnly = Fixture 'hard-link-shared-zone'
New-Item -ItemType Directory -Path (Join-Path $sharedOnly 'shared') | Out-Null
$first = Join-Path $sharedOnly 'shared\first.txt'
Set-Content -LiteralPath $first -Value 'shared data'
New-Item -ItemType HardLink -Path (Join-Path $sharedOnly 'shared\second.txt') -Target $first | Out-Null
Assert ((RepairZones $sharedOnly @('shared', 'service')) -eq 4) 'A hard link inside one zone was refused'

# A zone every account can already write (the machine-shared tree) holds
# links out of the tree on purpose: pnpm's store, a local git clone's
# objects. Refusing them dropped GezelService on upgrade. The file keeps its
# own access and stops inheriting, so the grants NSIS publishes afterwards
# never reach its other name; the same link anywhere else is still refused.
function RepairOpen([string]$path, [string[]]$zones, [string[]]$open) {
    [Gezel.Installer.ResetTreeAcl]::Run($path, $testOwner, $null, $null, $zones, $open, $null)
}
function AccessText([string]$path) {
    ((Get-Acl -LiteralPath $path).Access | ForEach-Object {
        "$($_.IdentityReference)|$($_.FileSystemRights)|$($_.AccessControlType)"
    } | Sort-Object) -join ';'
}
$store = Fixture 'pnpm-store'
$storeFile = Join-Path $store 'package.js'
Set-Content -LiteralPath $storeFile -Value 'module.exports = 1'
$storeAccess = AccessText $storeFile
$openZone = Fixture 'hard-link-open-zone'
New-Item -ItemType Directory -Path (Join-Path $openZone 'shared\projects\p\node_modules') | Out-Null
$linkedPackage = Join-Path $openZone 'shared\projects\p\node_modules\package.js'
New-Item -ItemType HardLink -Path $linkedPackage -Target $storeFile | Out-Null
$leftLinked = New-Object System.Collections.Generic.List[string]
$openCount = [Gezel.Installer.ResetTreeAcl]::Run($openZone, $testOwner, $null, $null, @('shared', 'service'), @('shared'), [Action[string,string]] {
    param($stage, $path)
    if ($stage -eq 'left-linked') { $leftLinked.Add($path) }
}.GetNewClosure())
Assert ($openCount -eq 5) "The open-zone repair secured $openCount entries"
Assert ($leftLinked.Count -eq 1 -and $leftLinked[0] -eq $linkedPackage) 'The outside-linked file was not reported'
Assert ((AccessText $storeFile) -eq $storeAccess) 'The outside name lost or gained access'
Assert ((Get-Acl -LiteralPath $storeFile).AreAccessRulesProtected) 'The outside-linked file still inherits'
Assert ((Get-Content -LiteralPath $linkedPackage).Trim() -eq 'module.exports = 1') 'Linked bytes changed'

$openRoot = Fixture 'hard-link-open-root'
New-Item -ItemType Directory -Path (Join-Path $openRoot 'projects'), (Join-Path $openRoot 'private') | Out-Null
$rootStoreFile = Join-Path $store 'other.js'
Set-Content -LiteralPath $rootStoreFile -Value 'other'
New-Item -ItemType HardLink -Path (Join-Path $openRoot 'projects\other.js') -Target $rootStoreFile | Out-Null
Assert ((RepairOpen $openRoot @('projects', 'gezels') @('projects', 'gezels')) -eq 3) 'A link out of an open zone was refused'
New-Item -ItemType HardLink -Path (Join-Path $openRoot 'private\other.js') -Target $rootStoreFile | Out-Null
$refused = $null
try { RepairOpen $openRoot @('projects', 'gezels') @('projects', 'gezels') | Out-Null } catch { $refused = $_.Exception.ToString() }
Assert ($refused -and $refused.Contains('cross trust zones')) "A link joining an open zone to the rest was accepted: $refused"

$closedStoreFile = Join-Path $store 'closed.js'
Set-Content -LiteralPath $closedStoreFile -Value 'closed'
$closedAcl = AclText $closedStoreFile
$closed = Fixture 'hard-link-closed-zone'
New-Item -ItemType Directory -Path (Join-Path $closed 'service') | Out-Null
New-Item -ItemType HardLink -Path (Join-Path $closed 'service\closed.js') -Target $closedStoreFile | Out-Null
$refused = $null
try { RepairOpen $closed @('shared', 'service') @('shared') | Out-Null } catch { $refused = $_.Exception.ToString() }
Assert ($refused -and $refused.Contains('a name outside the tree')) "A link out of a closed zone was accepted: $refused"
Assert ((AclText $closedStoreFile) -eq $closedAcl) 'A refused outside link changed its file'

$refused = $false
try { RepairOpen $closed @('shared') @('service') | Out-Null } catch { $refused = $true }
Assert $refused 'An open zone that is not a separate zone was accepted'

# A mutable handle acquired before us is a closed failure, not a reason to
# drop sharing restrictions or invoke the old recursive fallback.
$busy = Fixture 'busy'
$busyFile = Join-Path $busy 'busy.txt'
Set-Content -LiteralPath $busyFile -Value 'busy'
$busyBefore = AclText $busyFile
$held = [System.IO.File]::Open($busyFile, 'Open', 'ReadWrite', 'ReadWrite')
try {
    $refused = $false
    try { Repair $busy | Out-Null } catch { $refused = $true }
    Assert $refused 'An existing writable handle was ignored'
    Assert ((AclText $busyFile) -eq $busyBefore) 'Busy child changed before refusal'
} finally { $held.Dispose() }

# A reader that does not share delete is not a mutable handle. llama.cpp holds a
# loaded model that way, and an account-local engine may be reading one from the
# shared store while an upgrade secures it.
$reading = Fixture 'busy-reader'
$readFile = Join-Path $reading 'model.gguf'
Set-Content -LiteralPath $readFile -Value 'weights'
$readBefore = AclText $readFile
$held = [System.IO.File]::Open($readFile, 'Open', 'Read', 'ReadWrite')
try {
    Assert ((Repair $reading) -eq 2) 'A file someone is reading was not repaired'
    Assert ((AclText $readFile) -ne $readBefore) 'A file someone is reading kept its ACL'
} finally { $held.Dispose() }

# A file is pinned without reading it: a read-data open makes Defender scan the
# file first, which was 11.6 minutes of one install. An opener that shares with
# no reader gets in beside this pin only because the pin is not one. The pin
# must still bind: an open that asks for no data right at all pins nothing.
$filePin = Fixture 'file-pin'
$pinnedFile = Join-Path $filePin 'code.js'
Set-Content -LiteralPath $pinnedFile -Value 'code'
$script:pin = @{ Seen = $false; Unread = $false; WriterBlocked = $false; MoveBlocked = $false }
Repair $filePin {
    param($stage, $path)
    if ($stage -eq 'opened' -and $path -eq $pinnedFile) {
        $script:pin.Seen = $true
        try { [System.IO.File]::Open($path, 'Open', 'Read', 'Delete').Dispose(); $script:pin.Unread = $true }
        catch [System.IO.IOException] { }
        try { [System.IO.File]::Open($path, 'Open', 'ReadWrite', 'ReadWrite, Delete').Dispose() }
        catch [System.IO.IOException] { $script:pin.WriterBlocked = $true }
        try { [System.IO.File]::Move($path, $path + '.moved') }
        catch [System.IO.IOException] { $script:pin.MoveBlocked = $true }
    }
} | Out-Null
Assert $script:pin.Seen 'The file pin was not checked'
Assert $script:pin.Unread 'A file was opened for reading, which Defender scans'
Assert $script:pin.WriterBlocked 'A file could be opened for writing while it was pinned'
Assert $script:pin.MoveBlocked 'A file could be replaced while it was pinned'

# The listing is only a hint. A file replaced before it is opened is repaired as
# what it became: a directory with its contents, a junction as a link.
foreach ($case in @(
        @{ Name = 'file-becomes-directory'; Type = 'Directory'; Count = 3 },
        @{ Name = 'file-becomes-junction'; Type = 'Junction'; Count = 2 })) {
    $became = Fixture $case.Name
    $turn = Join-Path $became 'turn'
    Set-Content -LiteralPath $turn -Value 'file'
    $script:turned = $false
    $count = Repair $became {
        param($stage, $path)
        if ($stage -eq 'enumerated' -and $path -eq $turn -and !$script:turned) {
            [System.IO.File]::Delete($turn)
            if ($case.Type -eq 'Junction') { New-Item -ItemType Junction -Path $turn -Target $outside | Out-Null }
            else {
                New-Item -ItemType Directory -Path $turn | Out-Null
                Set-Content -LiteralPath (Join-Path $turn 'child.txt') -Value 'inside'
            }
            $script:turned = $true
        }
    }
    Assert $script:turned "The $($case.Name) replacement did not run"
    Assert ($count -eq $case.Count) "A $($case.Name) swap repaired $count entries"
}
Assert ((AclText $outside) -eq $outsideAcl) 'A file swapped for a junction was followed'
Assert ((AclText $marker) -eq $markerAcl) 'A file behind a swapped junction changed'

# An upgrade leaves the previous service tree out of the data-root repair only
# while it is still sealed as the installer published it and its sentinel
# matches the attestation. Every other state is repaired like any child.
$attested = 'ab' * 32
$sealedDacl = 'D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;OWNER)(A;OICI;0x1200a9;;;BU)(A;OICI;0x1200a9;;;S-1-5-80-1786395786-4294646720-3734801101-1595390539-2055821610)'
function SealedTree([string]$name, [string]$dacl, [string]$sentinel = $attested) {
    $parent = Fixture $name
    Set-Content -LiteralPath (Join-Path $parent 'other.txt') -Value 'other'
    $tree = Join-Path $parent 'service'
    New-Item -ItemType Directory -Path (Join-Path $tree 'dist') | Out-Null
    Set-Content -LiteralPath (Join-Path $tree 'dist\code.js') -Value 'code'
    if ($sentinel) { [System.IO.File]::WriteAllText((Join-Path $tree '.gezel-bundle.sha256'), $sentinel + "`n") }
    # An elevated token creates objects owned by Administrators, so the
    # trusted owner is set explicitly rather than assumed.
    $security = New-Object System.Security.AccessControl.DirectorySecurity
    $security.SetSecurityDescriptorSddlForm(('O:' + $testOwner + $dacl).Replace('OWNER', $testOwner), 'Owner, Access')
    [System.IO.Directory]::SetAccessControl($tree, $security)
    return $parent
}
function RepairKeeping([string]$path) {
    $script:keptPaths = @()
    [Gezel.Installer.ResetTreeAcl]::Run($path, $testOwner, 'service', $attested, [Action[string,string]] {
        param($stage, $entry)
        if ($stage -eq 'kept') { $script:keptPaths += $entry }
    })
}

$sealed = SealedTree 'sealed-tree' $sealedDacl
$sealedTree = Join-Path $sealed 'service'
$treeBefore = AclText $sealedTree
$codeBefore = AclText (Join-Path $sealedTree 'dist\code.js')
$count = RepairKeeping $sealed
Assert ($script:keptPaths.Count -eq 1 -and $script:keptPaths[0] -eq $sealedTree) 'A sealed, attested tree was repaired'
Assert ($count -eq 2) 'The repair walked into a kept tree'
Assert ((AclText $sealedTree) -eq $treeBefore) 'A kept tree changed'
Assert ((AclText (Join-Path $sealedTree 'dist\code.js')) -eq $codeBefore) 'A file in a kept tree changed'
Assert ((Get-Acl -LiteralPath $sealed).AreAccessRulesProtected) 'The root beside a kept tree was not secured'

foreach ($case in @(
        @{ Name = 'stale-attestation'; Dacl = $sealedDacl; Sentinel = ('cd' * 32); Count = 6 },
        @{ Name = 'no-sentinel'; Dacl = $sealedDacl; Sentinel = ''; Count = 5 },
        @{ Name = 'users-modify'; Dacl = $sealedDacl.Replace('(A;OICI;0x1200a9;;;BU)', '(A;OICI;0x1301bf;;;BU)'); Sentinel = $attested; Count = 6 },
        @{ Name = 'inherit-only-write'; Dacl = $sealedDacl + '(A;OICIIO;FA;;;BU)'; Sentinel = $attested; Count = 6 },
        @{ Name = 'unprotected'; Dacl = $sealedDacl.Replace('D:P', 'D:'); Sentinel = $attested; Count = 6 })) {
    $parent = SealedTree $case.Name $case.Dacl $case.Sentinel
    $count = RepairKeeping $parent
    Assert ($script:keptPaths.Count -eq 0) "A $($case.Name) tree was kept"
    Assert ($count -eq $case.Count) "A $($case.Name) tree was not fully repaired ($count entries)"
    Assert (!(Get-Acl -LiteralPath (Join-Path $parent 'service')).AreAccessRulesProtected) "A $($case.Name) tree kept its own DACL"
}

# A link where the sentinel belongs is read through nothing and never kept.
$linkedSentinel = SealedTree 'linked-sentinel' $sealedDacl ''
New-Item -ItemType Junction -Path (Join-Path $linkedSentinel 'service\.gezel-bundle.sha256') -Target $outside | Out-Null
Assert ((RepairKeeping $linkedSentinel) -eq 6) 'A tree with a linked sentinel was not fully repaired'
Assert ($script:keptPaths.Count -eq 0) 'A tree with a linked sentinel was kept'
Assert ((AclText $outside) -eq $outsideAcl) 'A linked sentinel target changed'

# A link in place of the tree is repaired as a link, never kept or followed.
$linkedTree = Fixture 'linked-tree'
New-Item -ItemType Junction -Path (Join-Path $linkedTree 'service') -Target $outside | Out-Null
Assert ((RepairKeeping $linkedTree) -eq 2) 'A linked tree was kept or followed'
Assert ((AclText $outside) -eq $outsideAcl) 'A linked tree target changed'

foreach ($arguments in @(@('a\b', $attested), @('..', $attested), @('service', 'not-a-sha'))) {
    $refused = $false
    try { [Gezel.Installer.ResetTreeAcl]::Run($sealed, $testOwner, $arguments[0], $arguments[1], $null) | Out-Null } catch { $refused = $true }
    Assert $refused "Accepted keep arguments $($arguments -join ', ')"
}

# An uninstall removes the service tree through the same kind of handles. Links
# go as links, a second name of an outside file goes as a name, and everything
# beside the tree stays.
function RemoveChild([string]$path, [string]$child, [Action[string,string]]$observe = $null) {
    [Gezel.Installer.RemoveTree]::Run($path, $child, $observe)
}
function ServiceTree([string]$name) {
    $parent = Fixture $name
    New-Item -ItemType Directory -Path (Join-Path $parent 'service\dist\bin'), (Join-Path $parent 'assets') | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $parent 'service\.gezel-bundle.sha256'), $attested + "`n")
    Set-Content -LiteralPath (Join-Path $parent 'service\dist\bin\gezeld.js') -Value 'code'
    Set-Content -LiteralPath (Join-Path $parent 'assets\model.bin') -Value 'weights'
    return $parent
}
$removal = ServiceTree 'remove-tree'
$removedTree = Join-Path $removal 'service'
$readOnly = Join-Path $removedTree 'read-only.js'
Set-Content -LiteralPath $readOnly -Value 'code'
Set-ItemProperty -LiteralPath $readOnly -Name IsReadOnly -Value $true
New-Item -ItemType Junction -Path (Join-Path $removedTree 'escape') -Target $outside | Out-Null
New-Item -ItemType Junction -Path (Join-Path $removedTree 'cycle') -Target $removal | Out-Null
New-Item -ItemType HardLink -Path (Join-Path $removedTree 'alias.txt') -Target $marker | Out-Null
$deep = $removedTree
for ($level = 0; $level -lt 6; $level++) {
    $deep = $deep + '\' + ('segment-' + ('x' * 55))
    [System.IO.Directory]::CreateDirectory('\\?\' + $deep) | Out-Null
}
[System.IO.File]::WriteAllText('\\?\' + $deep + '\leaf.txt', 'long path')
$script:openedPaths = @()
$result = RemoveChild $removal 'service' {
    param($stage, $path)
    if ($stage -eq 'opened') { $script:openedPaths += $path }
}
Assert ($result.Left.Count -eq 0) "The service tree was not removed completely: $($result.Left -join '; ')"
Assert ($result.Removed -eq 16) "Removed $($result.Removed) entries of the service tree"
Assert (!(Test-Path -LiteralPath $removedTree)) 'The service tree survived its removal'
Assert ($script:openedPaths[1] -eq (Join-Path $removedTree '.gezel-bundle.sha256')) 'The sentinel was not removed first'
Assert ((Get-Content -LiteralPath (Join-Path $removal 'assets\model.bin')).Trim() -eq 'weights') 'Data beside the tree was removed'
Assert ((Get-Content -LiteralPath $marker).Trim() -eq 'outside data') 'Removal reached an outside file'
Assert ((AclText $outside) -eq $outsideAcl -and (AclText $marker) -eq $markerAcl) 'Removal changed an outside ACL'
Assert (Test-Path -LiteralPath (Join-Path $outside 'nested')) 'Removal followed a junction'
$again = RemoveChild $removal 'service'
Assert ($again.Removed -eq 0 -and $again.Left.Count -eq 0) 'Removing an absent tree reported work'
$absent = RemoveChild (Join-Path $Scratch 'no-such-root') 'service'
Assert ($absent.Removed -eq 0 -and $absent.Left.Count -eq 0) 'Removing below an absent root reported work'

# A directory replaced by a junction after its parent was listed.
$removeSwap = ServiceTree 'remove-swap'
$swapTarget = Join-Path $removeSwap 'service\z-swap'
New-Item -ItemType Directory -Path $swapTarget | Out-Null
$script:swapped = $false
$result = RemoveChild $removeSwap 'service' {
    param($stage, $path)
    if ($stage -eq 'opened' -and $path.EndsWith('.gezel-bundle.sha256') -and !$script:swapped) {
        [System.IO.Directory]::Delete($swapTarget)
        New-Item -ItemType Junction -Path $swapTarget -Target $outside | Out-Null
        $script:swapped = $true
    }
}
Assert $script:swapped 'The replacement during removal did not run'
Assert ($result.Left.Count -eq 0 -and !(Test-Path -LiteralPath (Join-Path $removeSwap 'service'))) "A tree holding a swapped junction was not removed: $($result.Left -join '; ')"
Assert ((Get-Content -LiteralPath $marker).Trim() -eq 'outside data') 'Removal followed a swapped junction'
Assert (Test-Path -LiteralPath (Join-Path $outside 'nested')) 'Removal emptied a swapped junction target'

# A junction where the tree should be.
$removeLink = Fixture 'remove-link'
New-Item -ItemType Junction -Path (Join-Path $removeLink 'service') -Target $outside | Out-Null
$result = RemoveChild $removeLink 'service'
Assert ($result.Removed -eq 1 -and $result.Left.Count -eq 0) 'A linked tree was not removed as a link'
Assert ((Get-Content -LiteralPath $marker).Trim() -eq 'outside data') 'Removal followed a linked tree'

# A scanner reading a file shares delete and must not keep its folder. A daemon
# running from the tree does not: what it holds is left and reported, the rest
# and the sentinel go, and a later removal finishes.
$removeBusy = ServiceTree 'remove-busy'
$scanned = Join-Path $removeBusy 'service\dist\bin\gezeld.js'
$loaded = Join-Path $removeBusy 'service\addon.node'
Set-Content -LiteralPath $loaded -Value 'native'
$scan = [System.IO.File]::Open($scanned, 'Open', 'Read', 'ReadWrite, Delete')
$load = [System.IO.File]::Open($loaded, 'Open', 'Read', 'Read')
try {
    $result = RemoveChild $removeBusy 'service'
    Assert (!(Test-Path -LiteralPath (Join-Path $removeBusy 'service\dist'))) 'A scanned file kept its folder'
    Assert ($result.Left.Count -eq 2 -and $result.Left[0].StartsWith($loaded)) "Unexpected leftovers: $($result.Left -join '; ')"
    Assert (Test-Path -LiteralPath $loaded) 'A file in use was removed'
    Assert (!(Test-Path -LiteralPath (Join-Path $removeBusy 'service\.gezel-bundle.sha256'))) 'A partial tree kept its sentinel'
} finally { $scan.Dispose(); $load.Dispose() }
$result = RemoveChild $removeBusy 'service'
Assert ($result.Left.Count -eq 0 -and !(Test-Path -LiteralPath (Join-Path $removeBusy 'service'))) 'A second removal did not finish'

# A tree that cannot lose its sentinel keeps everything.
$removeSealed = ServiceTree 'remove-sentinel-held'
$heldSentinel = [System.IO.File]::Open((Join-Path $removeSealed 'service\.gezel-bundle.sha256'), 'Open', 'Read', 'Read')
try {
    $result = RemoveChild $removeSealed 'service'
    Assert ($result.Removed -eq 0 -and $result.Left.Count -gt 0) 'A tree whose sentinel is held was partly removed'
    Assert (Test-Path -LiteralPath (Join-Path $removeSealed 'service\dist\bin\gezeld.js')) 'Code was removed under a surviving sentinel'
} finally { $heldSentinel.Dispose() }

foreach ($bad in @('a\b', '..', '.', '')) {
    $refused = $false
    try { RemoveChild $removeSealed $bad | Out-Null } catch { $refused = $true }
    Assert $refused "Accepted removal of '$bad'"
}
$refused = $false
try { RemoveChild 'C:\' 'service' | Out-Null } catch { $refused = $true }
Assert $refused 'Accepted removal below a volume root'
$refused = $false
try { RemoveChild $rootLink 'nested' | Out-Null } catch { $refused = $true }
Assert $refused 'Accepted removal through a linked root'
Assert (Test-Path -LiteralPath (Join-Path $outside 'nested')) 'Removal went through a linked root'

# The release Windows runner is elevated. Exercise the actual production
# launcher/owner and privilege recovery there; ordinary desktop runs retain
# the same syscall/race coverage on files owned by the test account.
$principal = New-Object System.Security.Principal.WindowsPrincipal([System.Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $locked = Fixture 'production-privileges'
    $lockedFile = Join-Path $locked 'locked.txt'
    Set-Content -LiteralPath $lockedFile -Value 'private'
    $restoreAcl = Get-Acl -LiteralPath $lockedFile
    try {
        $lockedAcl = New-Object System.Security.AccessControl.FileSecurity
        $lockedAcl.SetSecurityDescriptorSddlForm('D:P(A;;FA;;;SY)')
        Set-Acl -LiteralPath $lockedFile -AclObject $lockedAcl
        & $Launcher reset-tree-acl -Root $locked
        Assert ($LASTEXITCODE -eq 0) 'Production privileged launcher failed'
        Assert ((Get-Acl -LiteralPath $lockedFile).GetOwner([System.Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-32-544') 'Production owner was not set'
        Write-Output 'Elevated production launcher passed'
    } finally { Set-Acl -LiteralPath $lockedFile -AclObject $restoreAcl }

    $publishedRoot = Fixture 'production-sealed'
    $publishedTree = Join-Path $publishedRoot 'service'
    New-Item -ItemType Directory -Path $publishedTree | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $publishedTree '.gezel-bundle.sha256'), $attested)
    $publishedAcl = New-Object System.Security.AccessControl.DirectorySecurity
    $publishedAcl.SetSecurityDescriptorSddlForm('O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)')
    [System.IO.Directory]::SetAccessControl($publishedTree, $publishedAcl)
    $launcherOutput = & $Launcher reset-tree-acl -Root $publishedRoot -KeepSealedChild service -SealedSha $attested
    Assert ($LASTEXITCODE -eq 0) 'Production launcher failed beside a sealed tree'
    Assert (($launcherOutput -join "`n").Contains("Left $publishedTree as published")) 'Production launcher repaired a sealed, attested tree'
    Write-Output 'Elevated sealed-tree launcher passed'

    # -SealedSha and -SeparateZones reach the repair only through the helper's
    # command line. An attestation that is not a sha256 must never keep the
    # tree the launcher just kept with a real one.
    $sealedSddl = AclText $publishedTree
    $unattested = Launch reset-tree-acl -Root $publishedRoot -KeepSealedChild service -SealedSha not-a-sha
    Assert ($unattested.Code -eq 0) "Production launcher failed on an unreadable attestation: $($unattested.Text)"
    Assert ($unattested.Text.Contains('No readable attestation for service; repairing it too.')) "Production launcher did not report the unreadable attestation: $($unattested.Text)"
    Assert (-not $unattested.Text.Contains('as published')) 'Production launcher kept a tree on an unreadable attestation'
    Assert ((AclText $publishedTree) -ne $sealedSddl) 'Production launcher left a tree with an unreadable attestation unrepaired'
    Write-Output 'Elevated attestation launcher passed'

    # A link from the private tree into shared is refused only because the
    # installer names shared a zone of its own. Without zones the root is one
    # zone and the same link is repaired, so the refusal proves the option
    # arrived, spaces after the commas included.
    $launchZones = Fixture 'production-zones'
    New-Item -ItemType Directory -Path (Join-Path $launchZones 'private'), (Join-Path $launchZones 'shared') | Out-Null
    $launchSecret = Join-Path $launchZones 'private\secret.txt'
    Set-Content -LiteralPath $launchSecret -Value 'private data'
    New-Item -ItemType HardLink -Path (Join-Path $launchZones 'shared\alias.txt') -Target $launchSecret | Out-Null
    $launchSecretAcl = AclText $launchSecret
    $crossed = Launch reset-tree-acl -Root $launchZones -SeparateZones 'shared, service'
    Assert ($crossed.Code -eq 1) "Production launcher accepted a hard link across zones (exit $($crossed.Code)): $($crossed.Text)"
    Assert ($crossed.Text.Contains('Refusing incomplete ACL repair: Refusing hard-linked file whose names cross trust zones')) "Production launcher refused for another reason: $($crossed.Text)"
    Assert ((AclText $launchSecret) -eq $launchSecretAcl) 'Production launcher changed a cross-zone file before refusal'
    $oneZone = Launch reset-tree-acl -Root $launchZones
    Assert ($oneZone.Code -eq 0) "Production launcher refused an in-tree hard link without zones: $($oneZone.Text)"
    Assert ($oneZone.Text.Contains('Secured 5 entries without following links.')) "Production launcher reported an unexpected repair: $($oneZone.Text)"
    Write-Output 'Elevated zone launcher passed'

    $launchRemoval = ServiceTree 'production-removal'
    $removedLaunch = Launch remove-tree -Root $launchRemoval -Child service
    Assert ($removedLaunch.Code -eq 0) "Production launcher failed to remove a tree: $($removedLaunch.Text)"
    Assert ($removedLaunch.Text.Contains('Removed 5 entries')) "Production launcher reported an unexpected removal: $($removedLaunch.Text)"
    Assert (!(Test-Path -LiteralPath (Join-Path $launchRemoval 'service'))) 'Production launcher left the tree'
    Assert (Test-Path -LiteralPath (Join-Path $launchRemoval 'assets\model.bin')) 'Production launcher removed data beside the tree'
    $heldLaunch = ServiceTree 'production-removal-held'
    $heldCode = [System.IO.File]::Open((Join-Path $heldLaunch 'service\dist\bin\gezeld.js'), 'Open', 'Read', 'Read')
    try { $partial = Launch remove-tree -Root $heldLaunch -Child service } finally { $heldCode.Dispose() }
    Assert ($partial.Code -eq 1) "Production launcher hid a partial removal: $($partial.Text)"
    Assert ($partial.Text.Contains('gezeld.js')) "Production launcher did not name what it left: $($partial.Text)"
    Write-Output 'Elevated removal launcher passed'
} else {
    Write-Output 'Elevated production launcher not run: current token is not elevated'
}
Write-Output 'ACL race regression tests passed'
