"""Stage the self-contained local dialogue runtime for Windows x64 packaging."""

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "build" / ".script-runtime-cache"
OUTPUT = ROOT / "build" / "script-runtime" / "x64"
LOCK = Path(__file__).with_name("script-runtime-win-x64.txt")
PYTHON_URL = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
CUBLAS_URL = ("https://developer.download.nvidia.com/compute/cuda/redist/libcublas/windows-x86_64/"
              "libcublas-windows-x86_64-12.8.4.1-archive.zip")
FFMPEG_URL = "https://github.com/GyanD/codexffmpeg/releases/download/8.1.2/ffmpeg-8.1.2-essentials_build.zip"
MSVC_URL = ("https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/"
            "9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe")
MSVC_FILES = ("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcruntime140_threads.dll")
MODEL_REVISION = "536b0662742c02347bc0e980a01041f333bce120"
MODEL_URL = f"https://huggingface.co/Systran/faster-whisper-small/resolve/{MODEL_REVISION}/"
POSE_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
            "pose_landmarker_lite/float16/1/pose_landmarker_lite.task")
POSE_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"
ARCHIVES = {
    PYTHON_URL: "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3",
    CUBLAS_URL: "57a470112cec7e112c95253dde8b3c7184d795dbd92b0bde77a4cb7f8c94c8aa",
    FFMPEG_URL: "db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec",
    MSVC_URL: "9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9",
}
MODEL_FILES = {
    "README.md": "329373481008c7c38654aff8ecdcf0163c211557cc7ba8e2ef6f2f84b4f75ec8",
    "config.json": "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828",
    "tokenizer.json": "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab",
    "vocabulary.txt": "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
    "model.bin": "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671",
}


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def download(url, expected, directory=CACHE):
    directory.mkdir(parents=True, exist_ok=True)
    name = url.rsplit("/", 1)[-1]
    target = directory / name
    if target.is_file() and digest(target) == expected:
        return target
    print(f"Downloading {name}", flush=True)
    for attempt in range(3):
        try:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as stream:
                temporary = Path(stream.name)
                with urllib.request.urlopen(url, timeout=90) as response:
                    shutil.copyfileobj(response, stream, length=1024 * 1024)
            try:
                if digest(temporary) != expected:
                    raise ValueError(f"SHA-256 mismatch for {name}")
                temporary.replace(target)
                return target
            finally:
                temporary.unlink(missing_ok=True)
        except (OSError, ValueError):
            if 'temporary' in locals():
                temporary.unlink(missing_ok=True)
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def extract_files(archive, destinations):
    with zipfile.ZipFile(archive) as bundle:
        for filename, target in destinations.items():
            member, = (name for name in bundle.namelist() if PurePosixPath(name).name == filename)
            target.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(member) as source, target.open("wb") as result:
                shutil.copyfileobj(source, result)


def extract_msvc(installer, python_dir):
    # The signed WiX Burn redistributable contains the manifest and payload CABs.
    # Read only the targeted app-local DLLs without running its setup.
    data = installer.read_bytes()
    cabinets = []
    for match in re.finditer(rb"MSCF\x00\x00\x00\x00", data):
        start = match.start()
        if data[start + 24:start + 26] != b"\x03\x01":
            continue
        size, = struct.unpack_from("<I", data, start + 8)
        if 36 <= size <= len(data) - start:
            cabinets.append(data[start:start + size])
    manifest_cab, payload_cab = cabinets
    expand = Path(os.environ["SystemRoot"]) / "System32" / "expand.exe"
    with tempfile.TemporaryDirectory(prefix="vc-runtime-", dir=python_dir.parent) as temporary:
        folder = Path(temporary)
        manifest = folder / "manifest.cab"
        payload = folder / "payload.cab"
        manifest.write_bytes(manifest_cab)
        payload.write_bytes(payload_cab)

        def unpack(archive, name):
            subprocess.run([expand, "-F:" + name, archive, folder], check=True, stdout=subprocess.DEVNULL)
            return folder / name

        root = ElementTree.parse(unpack(manifest, "0")).getroot()
        minimum, = (item.attrib["SourcePath"] for item in root.iter()
                    if item.attrib.get("FilePath", "").lower() == r"packages\vcruntimeminimum_amd64\cab1.cab")
        runtime_cab = unpack(payload, minimum)
        for dll in MSVC_FILES:
            unpack(runtime_cab, dll + "_amd64").replace(python_dir / dll)


def stage_runtime(stage, python_archive, cuda_archive, ffmpeg_archive, msvc_installer, model_files, pose_model):
    python_dir = stage / "python"
    with zipfile.ZipFile(python_archive) as bundle:
        bundle.extractall(python_dir)
    (python_dir / "python312._pth").write_text("python312.zip\n.\nLib/site-packages\n", encoding="ascii")
    extract_msvc(msvc_installer, python_dir)
    packages = python_dir / "Lib" / "site-packages"
    subprocess.run([
        sys.executable, "-m", "pip", "--disable-pip-version-check", "install", "--no-deps", "--no-compile",
        "--only-binary=:all:", "--platform", "win_amd64", "--python-version", "3.12", "--implementation", "cp",
        "--target", str(packages), "--requirement", str(LOCK),
    ], check=True)
    ctranslate = packages / "ctranslate2"
    extract_files(cuda_archive, {
        "LICENSE": stage / "licenses" / "NVIDIA-cuBLAS.txt",
        "cublas64_12.dll": ctranslate / "cublas64_12.dll",
        "cublasLt64_12.dll": ctranslate / "cublasLt64_12.dll",
    })
    extract_files(ffmpeg_archive, {
        "LICENSE": stage / "licenses" / "FFmpeg-Gyan.txt",
        "ffmpeg.exe": stage / "media" / "ffmpeg.exe",
        "ffprobe.exe": stage / "media" / "ffprobe.exe",
    })
    (stage / "licenses" / "FFmpeg-source.txt").write_text(
        "Gyan FFmpeg 8.1.2 essentials (standalone media process)\n"
        "Build and license: https://github.com/GyanD/codexffmpeg/releases/tag/8.1.2\n"
        "FFmpeg source: https://ffmpeg.org/releases/ffmpeg-8.1.2.tar.xz\n"
        "Build details and external library sources: https://www.gyan.dev/ffmpeg/builds/\n",
        encoding="utf-8",
    )
    (stage / "licenses" / "Microsoft-VC-runtime.txt").write_text(
        "Microsoft Visual C++ Redistributable 14.52.37029 x64 (app-local DLLs)\n"
        + MSVC_URL + "\n"
        "https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files\n",
        encoding="utf-8",
    )
    model_dir = stage / "models" / "whisper-small"
    model_dir.mkdir(parents=True)
    for file in model_files:
        shutil.copy2(file, model_dir / file.name)
    shutil.copy2(pose_model, stage / "models" / "pose_landmarker_lite.task")
    (stage / "licenses" / "MediaPipe-model.txt").write_text(
        f"MediaPipe Pose Landmarker Lite\n{POSE_URL}\n"
        "https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker\n",
        encoding="utf-8",
    )
    subprocess.run([stage / "python" / "python.exe", "-c",
                    "import av, ctranslate2, cv2, faster_whisper, mediapipe, onnxruntime, rapidocr"], check=True)


def main():
    manifest = {
        "builder": digest(Path(__file__)),
        "pythonPackages": digest(LOCK),
        "archives": ARCHIVES,
        "whisper": MODEL_REVISION,
        "modelFiles": MODEL_FILES,
        "poseModel": {POSE_URL: POSE_SHA256},
    }
    marker = OUTPUT / "runtime.json"
    required = ["python/python.exe", *(f"python/{dll}" for dll in MSVC_FILES), "media/ffmpeg.exe", "media/ffprobe.exe",
                "python/Lib/site-packages/ctranslate2/cublas64_12.dll",
                "python/Lib/site-packages/ctranslate2/cublasLt64_12.dll", "models/whisper-small/model.bin",
                "models/pose_landmarker_lite.task"]
    if marker.is_file() and json.loads(marker.read_text("utf-8")) == manifest and all(
        (OUTPUT / name).is_file() for name in required
    ):
        print("Windows x64 script runtime is ready.")
        return
    with ThreadPoolExecutor(max_workers=5) as workers:
        archives = [workers.submit(download, url, value) for url, value in ARCHIVES.items()]
        models = [workers.submit(download, MODEL_URL + name, value, CACHE / "whisper-small")
                  for name, value in MODEL_FILES.items()]
        pose = workers.submit(download, POSE_URL, POSE_SHA256)
        files = [future.result() for future in archives]
        model_files = [future.result() for future in models]
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".stage-", dir=OUTPUT.parent) as temporary:
        stage = Path(temporary) / "runtime"
        stage_runtime(stage, *files, model_files, pose.result())
        (stage / "runtime.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        if OUTPUT.exists():
            if OUTPUT.resolve() != OUTPUT.parent.resolve() / "x64":
                raise ValueError("Unexpected runtime output path")
            shutil.rmtree(OUTPUT)
        stage.rename(OUTPUT)
    print(f"Windows x64 script runtime staged at {OUTPUT}")


if __name__ == "__main__":
    main()
