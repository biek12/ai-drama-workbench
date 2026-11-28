"""Measure foreground pose and static-background motion for one physical shot."""

import json
import math
import os
import sys
from pathlib import Path

import av
import cv2 as cv
import mediapipe as mp
import numpy as np


def sampled_frames(source, duration):
    with av.open(source) as video:
        stream = video.streams.video[0]
        first_pts = None
        interval = max(1 / 12, duration / 720)
        next_time = 0
        for frame in video.decode(stream):
            if frame.time is None:
                continue
            if first_pts is None:
                first_pts = frame.time
            seconds = max(0, frame.time - first_pts)
            if seconds >= duration or seconds + 0.0001 < next_time:
                continue
            next_time = (math.floor(seconds / interval) + 1) * interval
            width = max(2, round(frame.width * min(1, 640 / max(frame.width, frame.height))))
            height = max(2, round(frame.height * min(1, 640 / max(frame.width, frame.height))))
            yield seconds, frame.reformat(width, height, format="rgb24").to_ndarray(), (frame.width, frame.height)


def get_pose(result, previous):
    if not result.pose_landmarks:
        return None, len(result.pose_landmarks)

    def score(index):
        pose = result.pose_landmarks[index]
        center = np.mean([(pose[j].x, pose[j].y) for j in (11, 12, 23, 24)], axis=0)
        if previous is not None:
            return -float(np.linalg.norm(center - previous))
        return abs(pose[23].y + pose[24].y - pose[11].y - pose[12].y)

    index = max(range(len(result.pose_landmarks)), key=score)
    pose = result.pose_landmarks[index]
    return [[round(p.x, 5), round(p.y, 5), round(p.z, 5),
             round(min(p.visibility or 0, p.presence or 0), 4)] for p in pose], len(result.pose_landmarks)


def background(gray, pose):
    mask = np.full(gray.shape, 255, np.uint8)
    if pose:
        height, width = gray.shape
        visible = [(x, y) for x, y, _, confidence in pose if confidence > 0.38]
        if visible:
            points = np.array(visible) * (width, height)
            left, top = np.maximum(0, points.min(axis=0) - (width * .08, height * .08)).astype(int)
            right, bottom = np.minimum((width, height), points.max(axis=0) + (width * .08, height * .08)).astype(int)
            mask[top:bottom, left:right] = 0
    return mask


def camera_step(previous, current, before, after):
    points = cv.goodFeaturesToTrack(previous, 220, .015, 8, mask=before)
    if points is None or len(points) < 10:
        return None
    moved, status, _ = cv.calcOpticalFlowPyrLK(previous, current, points, None)
    if moved is None:
        return None
    reversed_points, reversed_status, _ = cv.calcOpticalFlowPyrLK(current, previous, moved, None)
    if reversed_points is None:
        return None
    width, height = current.shape[1], current.shape[0]
    originals = points.reshape(-1, 2)
    destinations = moved.reshape(-1, 2)
    valid = status.ravel().astype(bool) & reversed_status.ravel().astype(bool)
    valid &= np.linalg.norm(reversed_points.reshape(-1, 2) - originals, axis=1) < 1.5
    valid &= np.isfinite(destinations).all(axis=1)
    source = originals[valid]
    target = destinations[valid]
    xy = np.clip(target, (0, 0), (width - 1, height - 1)).astype(int)
    keep = after[xy[:, 1], xy[:, 0]] != 0
    source, target = source[keep], target[keep]
    if len(source) < 10:
        return None
    affine, inliers = cv.estimateAffinePartial2D(source, target, method=cv.RANSAC, ransacReprojThreshold=2.0)
    if affine is None or inliers is None:
        return None
    good = source[inliers.ravel() == 1]
    if len(good) < 8 or len(good) / len(source) < .58 or np.ptp(good, axis=0).min() < min(width, height) * .1:
        return None
    scale = float(math.hypot(affine[0, 0], affine[1, 0]))
    center = np.array([width / 2, height / 2])
    delta = affine[:, :2] @ center + affine[:, 2] - center
    angle = float(math.atan2(affine[1, 0], affine[0, 0]))
    if not .86 < scale < 1.16 or abs(angle) > .22 or np.linalg.norm(delta) > max(width, height) * .24:
        return None
    return [float(delta[0] / width), float(delta[1] / height), math.log(scale), angle]


def measure(source, duration, model):
    cv.setNumThreads(2)
    vision = mp.tasks.vision
    options = vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_buffer=Path(model).read_bytes()),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=2,
    )
    shots = []
    previous_pose = None
    last_time = -1
    previous = previous_mask = None
    cumulative = np.zeros(4)
    usable = multiple = cropped = 0
    with vision.PoseLandmarker.create_from_options(options) as detector:
        for seconds, rgb, size in sampled_frames(source, duration):
            current = cv.cvtColor(rgb, cv.COLOR_RGB2GRAY)
            last_time = max(last_time + 1, round(seconds * 1000))
            result = detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), last_time)
            pose, count = get_pose(result, previous_pose)
            if pose:
                previous_pose = np.mean([(pose[j][0], pose[j][1]) for j in (11, 12, 23, 24)], axis=0)
                lower = [pose[j] for j in (27, 28, 31, 32)]
                cropped += int(not any(0 <= point[1] < .99 and point[3] >= .45 for point in lower))
            multiple += int(count > 1)
            mask = background(current, pose)
            step = camera_step(previous, current, previous_mask, mask) if previous is not None else None
            if step is not None:
                cumulative += step
                usable += 1
            shots.append({"t": round(seconds, 6), "pose": pose,
                          "camera": [round(float(v), 6) for v in cumulative], "track": step is not None})
            previous, previous_mask = current, mask
    if not shots:
        raise ValueError("No decodable video frames in this physical shot")
    pose_count = sum(sample["pose"] is not None for sample in shots)
    quality = usable / max(1, len(shots) - 1)
    span = np.ptp([frame["camera"] for frame in shots], axis=0)
    labels = ["横向移动", "纵向移动", "推拉或变焦", "滚转"]
    weights = span / [.035, .035, .045, .032]
    motion = "运镜待判定" if quality < .45 else labels[int(np.argmax(weights))] if max(weights) > 1 else "固定机位"
    warnings = []
    if quality < .65:
        warnings.append("静态背景跟踪不足，机位路径需要校对")
    if pose_count / len(shots) < .75:
        warnings.append("人物轮廓或关键点缺失，走位需要校对")
    if multiple:
        warnings.append("检测到多人，当前白模仅绘制主要人物")
    if pose_count and cropped > pose_count * .35:
        warnings.append("脚部多次离开画面，脚步和地面接触为估计")
    if motion == "推拉或变焦":
        warnings.append("背景缩放可能来自推拉或变焦，真实机位需要校对")
    return {"duration": duration, "width": size[0], "height": size[1], "samples": shots,
            "motion": motion, "backgroundCoverage": round(quality, 3), "poseCoverage": round(pose_count / len(shots), 3),
            "multiple": multiple, "warnings": warnings}


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "2")
    source_file, duration_seconds, model_file, output_file = sys.argv[1:]
    data = measure(source_file, float(duration_seconds), model_file)
    Path(output_file).write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")
