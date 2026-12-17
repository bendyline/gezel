#!/usr/bin/env bash
# build.sh — Linux + macOS build of sd-server from the pinned
# stable-diffusion.cpp upstream.
#
# Emits: native/build/<platform>/gezel-sd-server
#        (or native/build/<platform>-<backend>/ when SD_BACKEND_TAG=1)
#
# Detects the platform and enables the appropriate accelerator:
#   - darwin-arm64: Metal (-DSD_METAL=ON)
#   - darwin-x64:   CPU (Apple x86_64 can't target Metal)
#   - linux-x64:    Vulkan if the SDK is present, otherwise CPU
#
# Override the accelerator with SD_BACKEND={metal,vulkan,cuda,cpu}.
# Useful when testing a specific backend or when the autodetection
# picks the wrong one on an unusual host.

set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(cd "$here/../../.." && pwd)"

# ── 1. Ensure upstream is cloned + pinned ──────────────────────────
"$repo_root/native/scripts/fetch-upstream.sh" sd-cpp
src="$here/.upstream"

# ── 2. Resolve target platform ─────────────────────────────────────
os="$(uname -s)"
arch="$(uname -m)"
case "$os" in
  Darwin)
    case "$arch" in
      arm64) platform="darwin-arm64" ;;
      x86_64) platform="darwin-x64" ;;
      *) echo "unsupported macOS arch: $arch" >&2; exit 1 ;;
    esac
    ;;
  Linux)
    case "$arch" in
      x86_64) platform="linux-x64" ;;
      aarch64) platform="linux-arm64" ;;
      *) echo "unsupported Linux arch: $arch" >&2; exit 1 ;;
    esac
    ;;
  *)
    echo "unsupported OS: $os (use build.ps1 for Windows)" >&2
    exit 1
    ;;
esac

# ── 3. Resolve accelerator ─────────────────────────────────────────
backend="${SD_BACKEND:-auto}"
if [[ "$backend" == "auto" ]]; then
  case "$platform" in
    darwin-arm64) backend="metal" ;;
    darwin-x64)   backend="cpu" ;;
    linux-x64|linux-arm64)
      # Same detection order as llama-cpp's build.sh: prefer CUDA when
      # the toolkit is present (Jetson / DGX-class hosts), then Vulkan,
      # then CPU.
      #
      # This `auto` path is for LOCAL builds only. CI pins the backend
      # per matrix row via SD_BACKEND, because inferring it from
      # `command -v vulkaninfo` couples the shipped artifact to whether
      # the Vulkan SDK install step ran on that runner. It did on
      # linux-x64, so native-v0.1.18 shipped a Vulkan-linked sd-server
      # while an earlier version of this comment still claimed the
      # shipped default stayed CPU. Backend choice is a release
      # decision — keep it declared in the matrix, not inferred here.
      if command -v nvcc >/dev/null 2>&1; then
        backend="cuda"
      elif command -v vulkaninfo >/dev/null 2>&1; then
        backend="vulkan"
      else
        backend="cpu"
      fi
      ;;
  esac
fi

source_map_flags="-ffile-prefix-map=$src=stable-diffusion.cpp -fmacro-prefix-map=$src=stable-diffusion.cpp -fdebug-prefix-map=$src=stable-diffusion.cpp"
cmake_flags=(
  -DCMAKE_BUILD_TYPE=Release
  # Keep the CI checkout path out of __FILE__ assert strings; see the
  # longer note in native/engines/llama-cpp/build.sh. Unix-only.
  "-DCMAKE_C_FLAGS=$source_map_flags"
  "-DCMAKE_CXX_FLAGS=$source_map_flags"
  # Drops the unbundled libgomp.so.1 / VCOMP140.DLL load-time dependency
  # ggml's default OPENMP=ON bakes into libggml-base + libggml-cpu, and
  # here into sd-server itself. See the longer note in
  # native/engines/llama-cpp/build.sh.
  -DGGML_OPENMP=OFF
  # Do not pin the CPU backend to the build host. ggml defaults
  # GGML_NATIVE=ON, i.e. `-march=native`, so the shipped binary would
  # require whatever ISA the CI runner happened to have and SIGILL on
  # anything less. NATIVE=OFF gives ggml's declared baseline instead —
  # a floor we choose rather than one the runner pool chooses for us.
  # Unlike llama-cpp, sd.cpp cannot take the GGML_BACKEND_DL route to
  # per-ISA runtime dispatch: nothing in its sources calls
  # ggml_backend_load_all(), so dlopen-able backend modules would
  # register nothing and the server would find no backend at all.
  -DGGML_NATIVE=OFF
  # Upstream's examples/server/CMakeLists.txt auto-builds the
  # sdcpp-webui React frontend via `pnpm install && pnpm run
  # build` whenever `pnpm` is on PATH. CI's ubuntu-latest runner
  # doesn't have pnpm so it silently skips this; a dev host with
  # corepack-enabled pnpm tries to build and dies with `vite: not
  # found` because gezel's own pnpm-workspace.yaml further up the
  # tree makes pnpm treat the frontend's package.json as an
  # unmanaged dir. Gezel's UI talks to sd-server via its HTTP API
  # and doesn't load the built-in web UI, so disable the frontend
  # bundle outright — keeps the build deterministic across hosts
  # and matches the no-frontend binaries we already ship from CI.
  -DSD_SERVER_BUILD_FRONTEND=OFF
  # Upstream's SD_OPENSSL (default ON since master-1187) links whatever
  # OpenSSL 3 CMake finds into sd-server for its model downloader. On a
  # macOS runner that is Homebrew's libssl, which a user's machine does
  # not have. Gezel downloads models itself and never passes --autodl.
  -DSD_OPENSSL=OFF
)
if [[ "$os" == "Darwin" ]]; then
  macos_deployment_target="${MACOSX_DEPLOYMENT_TARGET:-13.3}"
  cmake_flags+=("-DCMAKE_OSX_DEPLOYMENT_TARGET=$macos_deployment_target")
fi
# NOTE: upstream removed the `SD_BUILD_SERVER` option (commit
# .../examples/CMakeLists.txt now unconditionally
# `add_subdirectory(server)`); passing it produces a "manually-
# specified variables were not used" CMake warning. Don't restore it.
case "$backend" in
  metal)
    cmake_flags+=(-DSD_METAL=ON)
    # With SD_METAL, upstream (since its src/core/metal/*.mm kernels) calls
    # enable_language(OBJC OBJCXX), so .m/.mm files compile under
    # CMAKE_OBJC_FLAGS / CMAKE_OBJCXX_FLAGS, which CMake does not seed from
    # the C/C++ flags. Without these, GGML_ASSERT's __FILE__ in those files
    # put the runner checkout path into gezel-sd-server (native-v0.1.67).
    cmake_flags+=(
      "-DCMAKE_OBJC_FLAGS=$source_map_flags"
      "-DCMAKE_OBJCXX_FLAGS=$source_map_flags"
    )
    ;;
  vulkan) cmake_flags+=(-DSD_VULKAN=ON) ;;
  cuda)
    cmake_flags+=(-DSD_CUDA=ON)
    cmake_flags+=(
      "-DCMAKE_CUDA_FLAGS=-Xcompiler=-ffile-prefix-map=$src=stable-diffusion.cpp -Xcompiler=-fmacro-prefix-map=$src=stable-diffusion.cpp -Xcompiler=-fdebug-prefix-map=$src=stable-diffusion.cpp"
    )
    # Release legs MUST set SD_CUDA_ARCH, for the reasons in llama-cpp's
    # LLAMA_CUDA_ARCH note. Left unset, ggml's portable default is nine
    # targets that ignore the platform: the first linux-arm64 CUDA build
    # compiled 50/61/70-virtual for a leg whose only purpose is GB10, and no
    # sm_121 at all. Each target is also another nvcc pass per object,
    # which is what ran both runners out of memory in run 36143841437.
    sd_cuda_arch="${SD_CUDA_ARCH:-}"
    if [[ -n "$sd_cuda_arch" ]]; then
      cmake_flags+=("-DCMAKE_CUDA_ARCHITECTURES=$sd_cuda_arch")
    fi
    echo "[build] cuda_architectures=${sd_cuda_arch:-unset (ggml defaults)}"
    ;;
  cpu)    : ;;
  *) echo "unknown SD_BACKEND=$backend (valid: metal, vulkan, cuda, cpu)" >&2; exit 1 ;;
esac
echo "[build] platform=$platform backend=$backend"

# ── 4. Configure + build ───────────────────────────────────────────
build_dir="$src/build-$platform-$backend"
cmake -S "$src" -B "$build_dir" "${cmake_flags[@]}"
# Never run a bare `-j`: it lets make fork every ready target at once. Run
# 36143841437 started ~40 ggml-cuda template instances inside one second on
# both 16GB hosted runners, and the OOM killer took cc1plus and then the
# runner agent itself ("received a shutdown signal", exit 143) — never a
# compile error. CUDA on Linux stays at -j2, as llama-cpp compiles the same
# ggml-cuda sources. The other legs got away with a bare `-j` until the
# master-1050 tree: native-v0.1.58 lost the linux-x64 Vulkan and
# linux-arm64 CPU runners the same way, both inside src/convert.cpp, and the
# Metal build that had taken 6 minutes took 82. Elsewhere the cap comes from
# cores and RAM, as llama-cpp's Darwin branch does. Override with
# SD_BUILD_JOBS=N.
jobs_flag="-j"
if [[ -n "${SD_BUILD_JOBS:-}" ]]; then
  jobs_flag="-j${SD_BUILD_JOBS}"
elif [[ "$os" == "Linux" && "$backend" == "cuda" ]]; then
  jobs_flag="-j2"
else
  # bash 3.2 on the macOS runner: plain arithmetic only.
  if [[ "$os" == "Darwin" ]]; then
    build_cores="$(sysctl -n hw.logicalcpu 2>/dev/null || echo 2)"
    build_mem_gb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 2147483648) / 1073741824 ))
  else
    build_cores="$(nproc 2>/dev/null || echo 2)"
    build_mem_gb=$(( $(awk '/^MemTotal:/ { print $2 }' /proc/meminfo 2>/dev/null || echo 2097152) / 1048576 ))
  fi
  # ~1.5GB per concurrent C++ job.
  build_jobs=$(( build_mem_gb * 2 / 3 ))
  if [[ "$build_cores" -lt "$build_jobs" ]]; then
    build_jobs="$build_cores"
  fi
  if [[ "$build_jobs" -lt 2 ]]; then
    build_jobs=2
  fi
  jobs_flag="-j${build_jobs}"
fi
echo "[build] parallelism: $jobs_flag"
cmake --build "$build_dir" --config Release --target sd-server $jobs_flag

# ── 5. Locate + strip the produced binary ──────────────────────────
found=""
while IFS= read -r -d '' f; do
  found="$f"
  break
done < <(find "$build_dir" -type f \( -name sd-server -o -name 'sd-server.exe' \) -perm -u+x -print0 2>/dev/null || true)

if [[ -z "$found" ]]; then
  echo "error: sd-server binary not produced under $build_dir" >&2
  echo "       inspect the CMake output above to see what target name upstream is using." >&2
  exit 1
fi
echo "[build] produced: $found"

# Strip debug symbols (smaller installer, same functionality). On macOS
# we strip after codesign at app-build time, so only strip on Linux
# here.
if [[ "$os" == "Linux" ]]; then
  strip -s "$found" 2>/dev/null || true
fi

# ── 6. Copy into the canonical output tree ─────────────────────────
# SD_BACKEND_TAG=1 emits to `native/build/<platform>-<backend>/` instead of
# the bare platform dir, mirroring llama-cpp's LLAMA_BACKEND_TAG. sd-cpp ships
# ONE portable binary per platform in the bare key plus, on Linux, a CUDA
# build in the `-cuda` key it shares with llama-server and ds4 — so a host
# with an NVIDIA GPU gets an accelerated sd-server while every other host
# still resolves a binary that runs. Without this the CUDA leg would overwrite
# the portable one at the same path and ship a binary that dies at exec on any
# machine without the CUDA runtime.
if [[ "${SD_BACKEND_TAG:-0}" == "1" ]]; then
  out_dir="$repo_root/native/build/$platform-$backend"
else
  out_dir="$repo_root/native/build/$platform"
fi
mkdir -p "$out_dir"
# Ship under a gezel- prefix (gezel-sd-server) for process attribution while
# preserving the stable-diffusion.cpp lineage. Only the installed file is
# prefixed — the cmake `--target`/`find` above keep the upstream name.
server_name="gezel-sd-server"
cp "$found" "$out_dir/$server_name"
chmod +x "$out_dir/$server_name"

# ── 7. Vulkan loader bundling (Linux) ──────────────────────────────
# A Vulkan build names `libvulkan.so.1` in DT_NEEDED, which is a
# load-time dependency, not a dlopen: without it the dynamic linker
# kills the process before main(), so sd.cpp never reaches its own
# "Using CPU backend" fallback. The loader comes from the `libvulkan1`
# package, which mainstream desktop images have but minimal/server
# images, some containers, and GPU-less WSL do not — and CI can never
# catch that, because the ldd smoke check runs on a runner where the
# Vulkan SDK was just installed.
#
# So bundle it (Apache-2.0, ~1 MB, redistributable — see NOTICE.md and
# native/licenses/manifest.json). The loader still discovers the host's
# ICDs through /usr/share/vulkan/icd.d, so a bundled loader plus system
# drivers is the normal, supported arrangement; when there is no usable
# device sd.cpp drops to CPU on its own.
if [[ "$os" == "Linux" && "$backend" == "vulkan" ]]; then
  vulkan_lib=""
  # Prefer the LunarG SDK copy CI installs (the canonical redistributable)
  # before the distro's, so the bundled loader matches what we built against.
  for candidate in \
      "${VULKAN_SDK:-}/lib" \
      /usr/lib/x86_64-linux-gnu \
      /usr/lib/aarch64-linux-gnu \
      /usr/lib64 \
      /usr/lib; do
    if [[ -n "$candidate" && -f "$candidate/libvulkan.so.1" ]]; then
      vulkan_lib="$candidate"
      break
    fi
  done
  if [[ -z "$vulkan_lib" ]]; then
    echo "[build] error: libvulkan.so.1 not found in \$VULKAN_SDK/lib, /usr/lib/{x86_64,aarch64}-linux-gnu, /usr/lib64, /usr/lib" >&2
    echo "[build]        a Vulkan build must ship the loader; install with:" >&2
    echo "[build]          sudo apt-get install -y libvulkan1" >&2
    exit 1
  fi
  # -L dereferences the SDK's libvulkan.so.1 -> libvulkan.so.1.x.yyy
  # symlink so the bundled file carries the SONAME the binary asks for.
  cp -L "$vulkan_lib/libvulkan.so.1" "$out_dir/libvulkan.so.1"
  echo "[build] bundled libvulkan.so.1 (from $vulkan_lib)"

  # sd-cpp links everything else statically, so it shipped with no rpath
  # at all until now — the bundled loader would be invisible without this.
  if ! command -v patchelf >/dev/null 2>&1; then
    echo "[build] installing patchelf for rpath fixup"
    sudo apt-get install -y --no-install-recommends patchelf
  fi
  patchelf --set-rpath '$ORIGIN' "$out_dir/$server_name"
  echo "[build] patchelf set rpath \$ORIGIN on $server_name"

  # Prove the binary now resolves the loader to the bundled copy rather
  # than to a host path that may not exist on a user's machine. Compare
  # realpaths: $ORIGIN resolves to the binary's *real* directory, so a
  # symlinked checkout would fail a plain string compare on $out_dir.
  # `env -u LD_LIBRARY_PATH` is load-bearing, not tidiness: CI exports
  # LD_LIBRARY_PATH=$VULKAN_SDK/lib for the build, and LD_LIBRARY_PATH is
  # searched BEFORE RUNPATH. Without unsetting it, ldd resolves the SDK's
  # loader rather than the bundled one and this check fails on a bundle that
  # is actually correct — the same reason build-native.yml's smoke step
  # unsets it.
  if command -v ldd >/dev/null 2>&1; then
    resolved="$(env -u LD_LIBRARY_PATH ldd "$out_dir/$server_name" 2>/dev/null | awk '/libvulkan\.so\.1/ {print $3}')"
    echo "[build] libvulkan.so.1 resolves to: ${resolved:-<unresolved>}"
    if [[ -z "$resolved" || ! -e "$resolved" ]]; then
      echo "[build] error: libvulkan.so.1 is unresolved after bundling — the rpath fixup did not take" >&2
      exit 1
    fi
    resolved_dir="$(cd "$(dirname "$resolved")" && pwd -P)"
    bundle_dir="$(cd "$out_dir" && pwd -P)"
    if [[ "$resolved_dir" != "$bundle_dir" ]]; then
      echo "[build] error: libvulkan.so.1 resolved to '$resolved', outside the bundle" >&2
      echo "[build]        expected it under $bundle_dir — the binary would depend on a host path" >&2
      exit 1
    fi
  fi
fi

# ── 7b. Linux CUDA: rpath only — llama's CUDA leg owns the redistributables ──
# Same arrangement ds4 uses, for the same reason. A CUDA sd-server dynamically
# links libcudart / libcublas, and it emits into the `-cuda` key where
# llama-server's CUDA leg has already staged them from the same toolkit. Do NOT
# stage our own copies: two writers into one directory would let merge order
# decide which build survives, and staging from a different path than llama's
# leg has already produced two different libcudart builds of the same version
# (see native/engines/ds4/build.sh §5b). One writer, everyone else sets rpath.
#
# The rpath itself is load-bearing: sd-cpp links everything else statically and
# so carries NO rpath by default, which is why the Vulkan branch above had to
# add one. Without this the shipped binary cannot see the sibling CUDA
# libraries and dies at exec on the user's machine — never in CI, where the
# toolkit is installed system-wide.
if [[ "$os" == "Linux" && "$backend" == "cuda" ]]; then
  if ! command -v patchelf >/dev/null 2>&1; then
    echo "[build] installing patchelf for rpath fixup"
    sudo apt-get install -y --no-install-recommends patchelf || true
  fi
  patchelf --set-rpath '$ORIGIN' "$out_dir/$server_name"
  echo "[build] patchelf set rpath \$ORIGIN on $server_name"
  if command -v ldd >/dev/null 2>&1; then
    echo "[build] cuda linkage:"
    env -u LD_LIBRARY_PATH ldd "$out_dir/$server_name" 2>/dev/null | sed 's/^/[build]   /' || true
  fi
fi

echo "[build] installed: $out_dir/$server_name"
echo "[build] sha256: $(shasum -a 256 "$out_dir/$server_name" | awk '{print $1}')"
