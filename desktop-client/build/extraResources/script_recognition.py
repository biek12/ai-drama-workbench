"""Run local dialogue recognition and emit ordered, timed cues as JSON."""

import json
import math
import os
import sys
from contextlib import redirect_stdout


def recognize_frames(file):
    import cv2
    import onnxruntime
    from rapidocr import RapidOCR

    providers = onnxruntime.get_available_providers()
    acceleration = {"EngineConfig.onnxruntime.use_cuda": "CUDAExecutionProvider" in providers,
                    "EngineConfig.onnxruntime.use_dml": "DmlExecutionProvider" in providers}
    engine = RapidOCR(params={"EngineConfig.onnxruntime.intra_op_num_threads": 2,
                              "EngineConfig.onnxruntime.inter_op_num_threads": 1, **acceleration})
    video = cv2.VideoCapture(file)
    try:
        fps = video.get(cv2.CAP_PROP_FPS)
        if not video.isOpened() or not math.isfinite(fps) or fps <= 0:
            raise ValueError("cannot read the video frame rate")
        stride = max(1, round(fps * 0.4))
        stride_ms = round(1000 * stride / fps)
        frame = 0
        active = None
        cues = []
        while video.grab():
            if frame % stride:
                frame += 1
                continue
            ok, image = video.retrieve()
            timestamp = video.get(cv2.CAP_PROP_POS_MSEC)
            at = round(timestamp if timestamp > 0 else 1000 * frame / fps)
            frame += 1
            if not ok:
                continue
            height, width = image.shape[:2]
            region = image[int(height * 0.55):int(height * 0.96), int(width * 0.06):int(width * 0.94)]
            if region.size == 0:
                continue
            if region.shape[1] > 960:
                region = cv2.resize(region, (960, round(region.shape[0] * 960 / region.shape[1])))
            result = engine(region, use_cls=False)
            rows = []
            for box, text, confidence in zip(
                result.boxes if result.boxes is not None else (),
                result.txts or (), result.scores or (),
            ):
                center_x, center_y = box.mean(axis=0)
                if confidence >= 0.70 and text.strip() and abs(center_x - region.shape[1] / 2) <= region.shape[1] * 0.35:
                    rows.append((float(center_y), float(center_x), text.strip()))
            caption = "\n".join(row[2] for row in sorted(rows))
            if active and active["text"] == caption:
                active["endMs"] = at + stride_ms
                active["count"] += 1
                continue
            if active and active.pop("count") >= 2:
                cues.append(active)
            active = {"startMs": at, "endMs": at + stride_ms, "text": caption, "count": 1} if caption else None
        if active and active.pop("count") >= 2:
            cues.append(active)
        return cues
    finally:
        video.release()


def transcribe_audio(file):
    import ctranslate2
    import numpy as np
    import wave
    from faster_whisper import WhisperModel

    model_name = os.environ.get("DRAMA_WHISPER_MODEL", "small")
    with wave.open(file, "rb") as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16000):
            raise ValueError("expected 16 kHz mono PCM audio")
        audio = np.frombuffer(source.readframes(source.getnframes()), dtype="<i2").astype(np.float32) / 32768

    def recognize(device):
        model = WhisperModel(model_name, device=device,
                             compute_type="float16" if device == "cuda" else "int8",
                             cpu_threads=min(4, os.cpu_count() or 1))
        segments, _ = model.transcribe(audio, vad_filter=True, condition_on_previous_text=False)
        cues = [{"startMs": round(segment.start * 1000), "endMs": round(segment.end * 1000),
                 "text": segment.text.strip()} for segment in segments if segment.text.strip()]
        return {"device": model.model.device, "cues": cues}

    try:
        if ctranslate2.get_cuda_device_count():
            return recognize("cuda")
    except (RuntimeError, OSError) as error:
        print(f"CUDA transcription failed. Retrying on CPU. {error}", file=sys.stderr)
    return recognize("cpu")


def main():
    mode, file = sys.argv[1:]
    with redirect_stdout(sys.stderr):
        result = {"cues": recognize_frames(file)} if mode == "ocr" else transcribe_audio(file)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
