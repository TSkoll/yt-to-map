"""Check that the Mapperatorinator runtime can import its dependencies and use CUDA.

The plugin runs this script after installation. It prints a single JSON line prefixed with
PROBE_JSON= so stdout noise from dependencies cannot corrupt the result.
"""

import importlib
import json
import os
import platform
import sys
import traceback


def main() -> int:
    result = {
        "ok": False,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "errors": [],
    }
    # Scripts run with the Mapperatorinator checkout as cwd; inference.py relies on that directory
    # being importable for the local osuT5 and osu_diffusion namespace packages.
    cwd = os.getcwd()
    if cwd not in sys.path:
        sys.path.insert(0, cwd)

    try:
        import torch

        result["torch"] = torch.__version__
        result["torchCudaBuild"] = torch.version.cuda
        result["cudaAvailable"] = bool(torch.cuda.is_available())
        if result["cudaAvailable"]:
            result["cudaDevice"] = torch.cuda.get_device_name(0)
            capability = torch.cuda.get_device_capability(0)
            result["cudaCapability"] = f"{capability[0]}.{capability[1]}"
            try:
                result["bf16Supported"] = bool(torch.cuda.is_bf16_supported(including_emulation=False))
            except TypeError:
                result["bf16Supported"] = bool(torch.cuda.is_bf16_supported())
        else:
            result["errors"].append("PyTorch cannot access a CUDA GPU (torch.cuda.is_available() is false).")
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

    result["ok"] = bool(result.get("cudaAvailable")) and not result["errors"]
    print("PROBE_JSON=" + json.dumps(result, ensure_ascii=True), flush=True)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
