"""Check that the Mapperatorinator runtime can import its dependencies and use the selected GPU backend.

The plugin runs this script after installation. It prints a single JSON line prefixed with
PROBE_JSON= so stdout noise from dependencies cannot corrupt the result.

Usage: python probe_runtime.py [--expected-backend auto|cuda|rocm|cpu]
"""

import importlib
import json
import os
import platform
import sys
import traceback


def parse_expected_backend(argv: list[str]) -> str:
    for index, arg in enumerate(argv):
        if arg == "--expected-backend" and index + 1 < len(argv):
            return argv[index + 1].strip().lower()
        if arg.startswith("--expected-backend="):
            return arg.split("=", 1)[1].strip().lower()
    return "auto"


def detect_torch_backend(torch_module) -> str:
    if getattr(torch_module.version, "hip", None) or getattr(torch_module.version, "rocm", None):
        return "rocm"
    if getattr(torch_module.version, "cuda", None):
        return "cuda"
    return "cpu"


def bf16_supported(torch_module) -> bool:
    try:
        try:
            return bool(torch_module.cuda.is_bf16_supported(including_emulation=False))
        except TypeError:
            return bool(torch_module.cuda.is_bf16_supported())
    except Exception:
        return False


def main() -> int:
    expected = parse_expected_backend(sys.argv[1:])
    result = {
        "ok": False,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "expectedBackend": expected,
        "errors": [],
    }
    # Scripts run with the Mapperatorinator checkout as cwd; inference.py relies on that directory
    # being importable for the local osuT5 and osu_diffusion namespace packages.
    cwd = os.getcwd()
    if cwd not in sys.path:
        sys.path.insert(0, cwd)

    torch_module = None
    try:
        import torch

        torch_module = torch
        result["torch"] = torch.__version__
        result["backend"] = detect_torch_backend(torch)
        result["torchCudaBuild"] = getattr(torch.version, "cuda", None)
        result["torchHipVersion"] = getattr(torch.version, "hip", None)
        result["torchRocmVersion"] = getattr(torch.version, "rocm", None)
        result["cudaAvailable"] = bool(torch.cuda.is_available())

        if expected not in ("auto", "cuda", "rocm", "cpu"):
            result["errors"].append(f"Unknown expected backend '{expected}'.")
        elif expected != "auto" and result["backend"] != expected:
            result["errors"].append(
                f"Expected the {expected} backend but the installed PyTorch is a {result['backend']} build."
            )

        active_backend = expected if expected in ("cuda", "rocm", "cpu") else result["backend"]
        if active_backend in ("cuda", "rocm"):
            if not result["cudaAvailable"]:
                label = "CUDA" if active_backend == "cuda" else "ROCm"
                result["errors"].append(
                    f"PyTorch cannot access a {label} GPU (torch.cuda.is_available() is false)."
                )
            else:
                try:
                    device_count = torch.cuda.device_count()
                    devices = []
                    for index in range(device_count):
                        props = torch.cuda.get_device_properties(index)
                        capability = torch.cuda.get_device_capability(index)
                        memory = getattr(props, "total_memory", None)
                        devices.append(
                            {
                                "index": index,
                                "name": torch.cuda.get_device_name(index),
                                "capability": f"{capability[0]}.{capability[1]}",
                                "memoryMiB": int(memory // (1024 * 1024)) if memory else None,
                            }
                        )
                    result["devices"] = devices
                    result["cudaDevice"] = torch.cuda.get_device_name(0)
                    capability = torch.cuda.get_device_capability(0)
                    result["cudaCapability"] = f"{capability[0]}.{capability[1]}"
                    result["bf16Supported"] = bf16_supported(torch)
                except Exception as exc:  # pragma: no cover - diagnostics path
                    result["errors"].append(f"GPU device query failed: {exc}")
        else:
            # CPU-only build: no GPU is expected. Record why if this was an explicit CPU choice.
            result["bf16Supported"] = False
    except Exception as exc:  # pragma: no cover - diagnostics path
        result["errors"].append(f"torch import failed: {exc}")
        result["traceback"] = traceback.format_exc(limit=3)

    modules = [
        ("transformers", "transformers"),
        ("hydra", "hydra-core"),
        ("rosu_pp_py", "rosu-pp-py"),
        ("slider", "slider"),
        ("osuT5", "osuT5 (local source)"),
        ("accelerate", "accelerate"),
    ]
    result["imports"] = {}
    for module_name, label in modules:
        try:
            module = importlib.import_module(module_name)
            result["imports"][label] = getattr(module, "__version__", "ok")
        except Exception as exc:
            result["imports"][label] = f"ERROR: {exc}"
            result["errors"].append(f"import {module_name} failed: {exc}")

    backend = result.get("backend")
    if backend == "cpu":
        # A CPU build is only valid when CPU was requested or auto-detected from a CPU wheel.
        backend_ok = expected in ("auto", "cpu")
    elif backend in ("cuda", "rocm"):
        backend_ok = bool(result.get("cudaAvailable")) and expected in ("auto", backend)
    else:
        backend_ok = False

    result["ok"] = bool(torch_module is not None) and backend_ok and not result["errors"]
    print("PROBE_JSON=" + json.dumps(result, ensure_ascii=True), flush=True)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
