# build.ps1 - Windows build of sd-server from the pinned
# stable-diffusion.cpp upstream.
#
# Emits: native/build/win32-{x64,arm64}/gezel-sd-server.exe
#        (or native/build/<platform>-<backend>/ when SD_BACKEND_TAG=1)
#
# Backend default is Vulkan - it works on virtually every modern GPU
# without requiring the CUDA toolkit. Override with $env:SD_BACKEND
# (values: vulkan, cuda, cpu). win32-arm64 builds cpu, or cuda for RTX Spark.
#
# Toolchain: this script bootstraps the Visual Studio developer environment
# for the requested target (via vswhere + the matching vcvars*.bat) and builds
# with the Ninja generator, which ships with VS. That is deliberate. CMake's Visual
# Studio generator auto-detects the MSVC toolset on most hosts, but
# newer VS + CMake combinations - notably "Visual Studio 18 2026" with
# CMake 4.x - fail that detection from a bare shell with "No
# CMAKE_C_COMPILER could be found" even when cl.exe is installed.
# Importing the dev environment and using Ninja is version-independent
# (VS 2019/2022/2026 alike) and faster than MSBuild.
#
# Prereqs: Visual Studio Build Tools with the "Desktop development
# with C++" workload (provides cl.exe, the Windows SDK, and - via the
# "C++ CMake tools for Windows" component - ninja.exe), CMake 3.18+,
# git. Vulkan backend also needs the Vulkan SDK installed (VULKAN_SDK
# set) so CMake can find vulkan-1.lib.

param()
$ErrorActionPreference = 'Stop'

# Import the Visual Studio target environment into this session so cl.exe,
# clang, Ninja, the correct-architecture CRT, and the Windows SDK land on PATH for the
# cmake calls below. Located via vswhere (ships with every VS 2017+
# install). The environment is captured from the target-specific vcvars
# script rather than Enter-VsDevShell because the vcvars contract is stable across VS
# versions while the DevShell module API has shifted between them.
function Import-VsDevEnv {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path $vswhere)) {
    throw "vswhere not found at $vswhere. Install Visual Studio Build Tools with the 'Desktop development with C++' workload."
  }
  $hostIsArm64 = $env:PROCESSOR_ARCHITECTURE -match '^(ARM64|aarch64)$'
  if ($isArm64) {
    $vcComponent = 'Microsoft.VisualStudio.Component.VC.Tools.ARM64'
    $vcvarsScript = if ($hostIsArm64) { 'vcvarsarm64.bat' } else { 'vcvarsamd64_arm64.bat' }
    $expectedVsTarget = 'arm64'
  } else {
    $vcComponent = 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64'
    $vcvarsScript = 'vcvars64.bat'
    $expectedVsTarget = 'x64'
  }

  $vsPath = & $vswhere -latest -products * -requires $vcComponent -property installationPath
  if (-not $vsPath) {
    throw "No Visual Studio install with the $vcComponent toolset found. Install the matching C++ workload."
  }
  $vcvars = Join-Path $vsPath "VC\Auxiliary\Build\$vcvarsScript"
  if (-not (Test-Path $vcvars)) {
    throw "$vcvarsScript not found at $vcvars - the VS install looks incomplete."
  }
  Write-Host "[build] importing VS $expectedVsTarget dev environment from $vsPath ($vcvarsScript)"
  # Redirect vcvars' own banner to nul; `&& set` then dumps the
  # resulting environment one KEY=VALUE per line, but only if vcvars
  # succeeded. Re-import each var into this process so the child
  # cmake / ninja / cl inherit it. SetEnvironmentVariable (not Set-Item
  # env:) handles names with parens like ProgramFiles(x86).
  $envText = & $env:ComSpec /d /c "`"$vcvars`" >nul 2>&1 && set"
  if ($LASTEXITCODE -ne 0) { throw "$vcvarsScript failed (exit $LASTEXITCODE)" }
  $devPath = $null
  foreach ($line in $envText) {
    if ($line -match '^([^=]+)=(.*)$') {
      $name = $matches[1]
      $value = $matches[2]
      if ($name -ieq 'Path') {
        if (-not $devPath -or $value -match '\\VC\\Tools\\(?:MSVC|Llvm)\\') {
          $devPath = $value
        }
        continue
      }
      [System.Environment]::SetEnvironmentVariable($name, $value, 'Process')
    }
  }
  if (-not $devPath) { throw "$vcvarsScript did not produce a PATH value" }
  [System.Environment]::SetEnvironmentVariable('Path', $devPath, 'Process')
  if (-not $env:VSCMD_ARG_TGT_ARCH -or $env:VSCMD_ARG_TGT_ARCH -ine $expectedVsTarget) {
    throw "$vcvarsScript selected target '$env:VSCMD_ARG_TGT_ARCH'; expected '$expectedVsTarget'"
  }
  if (-not (Get-Command cl -ErrorAction SilentlyContinue)) {
    throw "cl.exe is still not on PATH after importing the VS dev environment."
  }
}

# CMake refuses to reconfigure a build dir created with a different
# generator ("does not match the generator used previously"). When an
# existing checkout switches from the old VS-generator builds to Ninja,
# wipe the stale cache so the configure starts clean.
function Reset-BuildDirIfGeneratorChanged {
  param([string]$BuildDir, [string]$Generator)
  $cache = Join-Path $BuildDir 'CMakeCache.txt'
  if (-not (Test-Path $cache)) { return }
  $match = Select-String -Path $cache -Pattern '^CMAKE_GENERATOR:INTERNAL=(.*)$' | Select-Object -First 1
  $cached = ''
  if ($match) { $cached = $match.Matches[0].Groups[1].Value }
  if ($cached -ne $Generator) {
    Write-Host "[build] existing build dir uses generator '$cached', want '$Generator' - wiping $BuildDir"
    Remove-Item -Recurse -Force $BuildDir
  }
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Resolve-Path (Join-Path $here '..\..\..') | Select-Object -ExpandProperty Path

# --- 1. Ensure upstream is cloned + pinned ---
# Shell out to bash if it's available (Git for Windows ships bash),
# otherwise replicate the minimum logic inline. Keeping one source of
# truth reduces drift.
$fetchScript = Join-Path $repoRoot 'native\scripts\fetch-upstream.sh'
$bash = Get-Command bash -ErrorAction SilentlyContinue
if ($null -ne $bash) {
  Write-Host "[build] running fetch-upstream.sh via bash"
  & $bash.Source -c "`"$($fetchScript -replace '\\','/')`" sd-cpp"
  if ($LASTEXITCODE -ne 0) { throw "fetch-upstream.sh failed" }
} else {
  Write-Host "[build] bash not on PATH - falling back to inline clone"
  $versionFile = Join-Path $here 'VERSION'
  $contents = Get-Content $versionFile
  $upstream = ($contents | Where-Object { $_ -match '^upstream=' }) -replace '^upstream=',''
  $commit   = ($contents | Where-Object { $_ -match '^commit=' })   -replace '^commit=',''
  if ($commit -notmatch '^[0-9a-f]{40}$') {
    throw "VERSION's commit sha is not a 40-char hex string: $commit"
  }
  $target = Join-Path $here '.upstream'
  if (-not (Test-Path (Join-Path $target '.git'))) {
    git clone --filter=tree:0 $upstream $target
  }
  git -C $target fetch --tags origin $commit
  git -C $target checkout --detach $commit
  git -C $target submodule update --init --recursive --depth 1
}

$src = Join-Path $here '.upstream'

# -- Resolve target architecture -----------------------------------
# Windows ships on x64 and arm64 (Snapdragon X / WoA). GEZEL_TARGET_ARCH
# overrides the host's own architecture for cross-builds and for testing
# this branch from an x64 machine.
$targetArch = if ($env:GEZEL_TARGET_ARCH) {
  $env:GEZEL_TARGET_ARCH
} else {
  $env:PROCESSOR_ARCHITECTURE
}
switch -Regex ($targetArch) {
  '^(ARM64|aarch64)$'    { $platform = 'win32-arm64'; break }
  '^(AMD64|x64|x86_64)$' { $platform = 'win32-x64';   break }
  default { throw "unsupported Windows architecture: $targetArch (set GEZEL_TARGET_ARCH to x64 or arm64)" }
}
$isArm64 = $platform -eq 'win32-arm64'

# --- 2. Resolve accelerator ---
$backend = if ($env:SD_BACKEND) { $env:SD_BACKEND } else { 'vulkan' }
if ($isArm64) {
  # Windows-on-ARM builds CPU, or CUDA for RTX Spark (NVIDIA N1X; CUDA 13.4 is
  # the first toolkit with Windows ARM64 support). There is no Vulkan leg, so
  # the Vulkan default falls back to CPU as it always has.
  if ($backend -eq 'vulkan') { $backend = 'cpu' }
  if ($backend -notin @('cpu', 'cuda')) {
    throw "SD_BACKEND=$backend is not available on win32-arm64 (cpu or cuda)"
  }
}
$arm64Cuda = $isArm64 -and $backend -eq 'cuda'
$cmakeFlags = @(
  '-DCMAKE_BUILD_TYPE=Release',
  # Drops the unbundled VCOMP140.DLL import ggml's default OPENMP=ON
  # bakes into ggml-base.dll + ggml-cpu.dll and into sd-server.exe
  # itself. See the longer note in native/engines/llama-cpp/build.sh.
  '-DGGML_OPENMP=OFF',
  # Portable CPU code. build.sh has always passed this; build.ps1 did not,
  # so the Windows binaries were compiled for whatever ISA the runner
  # happened to report - the native-v0.1.29 SIGILL shape, latent on x64 and
  # immediate on arm64, where the CI runners have SVE2 and no shipping
  # laptop does. sd.cpp cannot take llama's GGML_BACKEND_DL dispatch route
  # (see build.sh), so OFF plus a declared baseline is the whole defence.
  '-DGGML_NATIVE=OFF',
  # See build.sh: upstream auto-builds the sdcpp-webui React frontend
  # whenever pnpm is on PATH, and gezel's own pnpm-workspace.yaml
  # confuses that install. Disable so the build is deterministic and
  # matches what CI ships (which never had pnpm installed either).
  '-DSD_SERVER_BUILD_FRONTEND=OFF',
  # See build.sh: no OpenSSL in sd-server. Gezel downloads models itself.
  '-DSD_OPENSSL=OFF'
)
if ($isArm64) {
  # `/bigobj` below is MSVC syntax the clang driver does not accept; LLVM's
  # COFF writer raises the section limit on its own, so arm64 needs no
  # equivalent. The ISA baseline comes from the shared toolchain file.
  $armArch = if ($env:SD_ARM_ARCH) { $env:SD_ARM_ARCH } else { 'armv8.2-a+dotprod+fp16' }
  $cmakeFlags += "-DGGML_CPU_ARM_ARCH=$armArch"
} else {
  # stable-diffusion.cpp's generated translation unit exceeds COFF's default
  # section count on current MSVC. /bigobj raises that object-file limit.
  $cmakeFlags += '-DCMAKE_CXX_FLAGS=/bigobj'
}
# NOTE: upstream removed the `SD_BUILD_SERVER` option - the server is
# now an unconditional `add_subdirectory(server)`. Don't reintroduce it.
$sdCudaArch = if ($env:SD_CUDA_ARCH) { $env:SD_CUDA_ARCH } else { '' }
switch ($backend) {
  'vulkan' { $cmakeFlags += '-DSD_VULKAN=ON' }
  'cuda'   {
    $cmakeFlags += '-DSD_CUDA=ON'
    # Release legs always pin this; see SD_CUDA_ARCH in build-native.yml.
    if ($sdCudaArch) { $cmakeFlags += "-DCMAKE_CUDA_ARCHITECTURES=$sdCudaArch" }
  }
  'cpu'    { }
  default  { throw "unknown SD_BACKEND=$backend (valid: vulkan, cuda, cpu)" }
}
Write-Host "[build] platform=$platform backend=$backend cuda_architectures=$(if ($sdCudaArch) { $sdCudaArch } else { 'unset' })"

# --- 3. Bring up the MSVC toolchain (cl + ninja + Windows SDK) ---
Import-VsDevEnv
if (-not (Get-Command ninja -ErrorAction SilentlyContinue)) {
  throw "ninja not found after importing the VS dev environment. Install the 'C++ CMake tools for Windows' component in the VS installer."
}

# --- 4. Configure + build (Ninja) ---
# arm64 goes through clang: ggml raises
# `FATAL_ERROR "MSVC is not supported for ARM, use clang"`. Shared toolchain
# file so llama-cpp, sd-cpp and whisper-cpp cannot drift apart on flags.
$toolchainArgs = @()
if ($isArm64) {
  $toolchain = Join-Path $repoRoot 'native\cmake\arm64-windows-llvm.cmake'
  if (-not (Test-Path $toolchain)) { throw "arm64 toolchain file not found at $toolchain" }
  if (-not (Get-Command clang -ErrorAction SilentlyContinue)) {
    throw "clang is not on PATH; the win32-arm64 build needs the LLVM toolchain"
  }
  $toolchainArgs = @("-DCMAKE_TOOLCHAIN_FILE=$toolchain", "-DGEZEL_ARM_ARCH=$armArch")
  # C and C++ stay on clang and the declared baseline; the CUDA half of the
  # toolchain (shared with llama-cpp) points nvcc at cl.exe and the ARM64
  # import libraries. sd.cpp links its CUDA code into this one executable.
  if ($arm64Cuda) {
    $toolchainArgs += '-DGEZEL_ARM64_CUDA=ON'
    # Every CUDA object must use the DLL C runtime (/MD), like the clang ones.
    # sd.cpp's top level declares CMake 3.12, so CMP0091 is OLD there and its
    # own CUDA code (src/core/cuda, the CUTLASS kernels) gets no runtime flag;
    # cl.exe then defaults to /MT and the link fails ("/failifmismatch:
    # mismatch detected for 'RuntimeLibrary'", native-v0.1.59). x64 escapes
    # by accident: with cl.exe compiling C++, Windows-MSVC.cmake's include
    # guard bakes -MD into the shared CUDA flags. It has to be a -D, since the
    # policy is settled on the top level's first line, before the toolchain.
    $toolchainArgs += '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW'
  }
}

# sd.cpp's ggml-cuda chooses the flags it hands nvcc's host compiler from the
# C++ compiler (`if (NOT MSVC)`). In the clang arm64 build that would give
# cl.exe the GCC flag -Wno-pedantic and withhold the /Zc:preprocessor that
# CUDA 13's CCCL requires under MSVC. nvcc's only host compiler on Windows is
# cl.exe, so key both conditions on WIN32 as well. Each line must match
# exactly once, so an upstream change fails here rather than inside nvcc.
$ggmlDir = Join-Path $src 'ggml'
$ggmlCudaCmake = 'src/ggml-cuda/CMakeLists.txt'
$hostFlagRewrites = @(
  @('if (GGML_ALL_WARNINGS AND NOT MSVC)', 'if (GGML_ALL_WARNINGS AND NOT MSVC AND NOT WIN32)'),
  @('if (NOT MSVC)', 'if (NOT MSVC AND NOT WIN32)')
)
if ($arm64Cuda) {
  & git -C $ggmlDir checkout -- $ggmlCudaCmake
  if ($LASTEXITCODE -ne 0) { throw "could not reset $ggmlCudaCmake in the ggml submodule" }
  $cmakePath = Join-Path $ggmlDir $ggmlCudaCmake
  $text = [System.IO.File]::ReadAllText($cmakePath)
  foreach ($rewrite in $hostFlagRewrites) {
    $count = ([regex]::Matches($text, [regex]::Escape($rewrite[0]))).Count
    if ($count -ne 1) {
      throw "expected '$($rewrite[0])' once in $ggmlCudaCmake, found $count - recheck the WIN32 host-flag rewrite against the new pin"
    }
    $text = $text.Replace($rewrite[0], $rewrite[1])
  }
  [System.IO.File]::WriteAllText($cmakePath, $text, [System.Text.UTF8Encoding]::new($false))
  Write-Host "[build] ggml-cuda host flags keyed on WIN32 (cl.exe) for the clang arm64 build"
}

$buildDir = Join-Path $src "build-$platform-$backend"
try {
  Reset-BuildDirIfGeneratorChanged $buildDir 'Ninja'
  & cmake -S $src -B $buildDir -G Ninja @toolchainArgs @cmakeFlags
  if ($LASTEXITCODE -ne 0) { throw "cmake configure failed" }
  & cmake --build $buildDir --target sd-server -j
  if ($LASTEXITCODE -ne 0) { throw "cmake build failed" }
} finally {
  if ($arm64Cuda) {
    & git -C $ggmlDir checkout -- $ggmlCudaCmake
    if ($LASTEXITCODE -ne 0) { Write-Warning "could not restore $ggmlCudaCmake in the ggml submodule" }
  }
}

# --- 5. Locate + copy the produced binary ---
$found = Get-ChildItem -Path $buildDir -Recurse -Filter 'sd-server.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $found) {
  throw "sd-server.exe not produced under $buildDir - check CMake output for the target name upstream is using."
}
Write-Host "[build] produced: $($found.FullName)"

# SD_BACKEND_TAG=1 emits to `<platform>-<backend>/`, as build.sh does: the
# CUDA build joins llama-server in the `-cuda` key, whose llama leg stages the
# NVIDIA runtime DLLs this binary imports, instead of overwriting the
# portable build in the bare key.
$outKey = if ($env:SD_BACKEND_TAG -eq '1') { "$platform-$backend" } else { $platform }
$outDir = Join-Path $repoRoot "native\build\$outKey"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
# Ship under a gezel- prefix (gezel-sd-server.exe) for process attribution
# while preserving the stable-diffusion.cpp lineage. Only the installed file
# is prefixed; the cmake --target / filter above keep the upstream name.
$serverName = 'gezel-sd-server.exe'
Copy-Item $found.FullName (Join-Path $outDir $serverName) -Force
$hash = (Get-FileHash -Algorithm SHA256 (Join-Path $outDir $serverName)).Hash
Write-Host "[build] installed: $(Join-Path $outDir $serverName)"
Write-Host "[build] sha256: $hash"
