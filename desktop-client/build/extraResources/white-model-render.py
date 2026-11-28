# SPDX-License-Identifier: GPL-2.0-or-later
"""Build and render an editable Blender previsualization from shot measurements."""

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


def gray(name, level):
    material = bpy.data.materials.new(name)
    material.diffuse_color = (level, level, level, 1)
    return material


def mesh(name, location, scale, material, shape):
    if shape == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=1, location=location)
    elif shape == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=1, depth=2, location=location)
    else:
        bpy.ops.mesh.primitive_cube_add(size=2, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    obj.data.materials.append(material)
    if shape != "box":
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    return obj


def area(name, location, power, size):
    data = bpy.data.lights.new(name, "AREA")
    light = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(light)
    light.location = location
    light.rotation_euler = (Vector((0, 0, 1)) - light.location).to_track_quat("-Z", "Y").to_euler()
    data.energy, data.size = power, size


def key(obj, frame, *fields):
    for field in fields:
        obj.keyframe_insert(data_path=field, frame=frame, group=obj.name)


def configure_camera(camera, value, motion):
    dx, dy, scale, angle = (0, 0, 0, 0) if motion == "fixed" else value
    dx, dy = (min(.6, max(-.6, part)) for part in (dx, dy))
    gain = math.exp(min(.43, max(-.43, scale)))
    offset_x, offset_z = (0, 0) if motion == "pan" else (-dx * 3.5, dy * 2)
    camera.location = (offset_x, -5 / gain if motion == "estimated" else -5, 1.62 + offset_z)
    target = (offset_x, 0, 1.14 + offset_z) if motion == "truck" else (-dx * 5.5, 0, 1.14 + dy * 3.7)
    camera.rotation_euler = (Vector(target) - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.rotation_euler.rotate_axis("Z", -min(.4, max(-.4, angle)))
    camera.data.lens = 36 * gain if motion == "zoom" else 36


def joints(camera, scene, pose, hip_depth):
    corners = camera.data.view_frame(scene=scene)
    left, right = min(v.x / -v.z for v in corners), max(v.x / -v.z for v in corners)
    bottom, top = min(v.y / -v.z for v in corners), max(v.y / -v.z for v in corners)
    camera_transform = camera.rotation_euler.to_matrix()
    points = {}
    for index, (x, y, z, _) in enumerate(pose):
        depth = min(15, max(.4, hip_depth + max(-.6, min(.6, z)) * 1.45))
        camera_point = Vector(((left + (right - left) * x) * depth,
                               (top + (bottom - top) * y) * depth, -depth))
        points[index] = camera.location + camera_transform @ camera_point
    return points


def visible_scale(pose, previous):
    shoulder = (pose[11][1] + pose[12][1]) / 2
    hip = (pose[23][1] + pose[24][1]) / 2
    return min(11, max(1.6, .72 / max(.055, abs(hip - shoulder)))) if min(
        pose[index][3] for index in (11, 12, 23, 24)) > .45 else previous


def lowest_foot(pose, points):
    visible = [index for index in (29, 30, 31, 32)
               if pose[index][3] >= .55 and 0 < pose[index][1] < .99]
    return min(visible, key=lambda index: points[index].z) if visible else None


def ground_level(camera, scene, samples, mode):
    for sample in samples:
        pose = sample["pose"]
        if not pose:
            continue
        configure_camera(camera, sample["camera"], mode)
        points = joints(camera, scene, pose, visible_scale(pose, 4.4))
        foot = lowest_foot(pose, points)
        if foot is not None and -1.3 <= points[foot].z < 1.15:
            return points[foot].z
    return 0


def prepare_poses(samples):
    observed = [sample["pose"] for sample in samples if sample["pose"]]
    if not observed:
        return False
    previous = observed[0]
    for sample in samples:
        if sample["pose"]:
            previous = [[*p[:3], p[3]] if p[3] > .34 else [*previous[index][:3], p[3]]
                        for index, p in enumerate(sample["pose"])]
        sample["pose"] = previous
    return True


def build(payload, directory):
    evidence, plan = payload["evidence"], payload["plan"]
    samples = evidence["samples"]
    actors_visible = prepare_poses(samples)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    floor = gray("Floor gray", .27)
    grid = gray("Ground references", .36)
    clay = gray("Character clay", .67)
    area("Key", (-3, -4, 7), 1050, 6)
    area("Fill", (4, 2, 6), 720, 7)
    scene.world = bpy.data.worlds.new("Neutral studio")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get("Background").inputs[0].default_value = (.23, .23, .23, 1)
    scene.world.node_tree.nodes.get("Background").inputs[1].default_value = .55
    camera = bpy.data.objects.new("Reference camera", bpy.data.cameras.new("Reference camera"))
    bpy.context.collection.objects.link(camera)
    scene.camera = camera
    body = []
    head = None
    if actors_visible:
        head = mesh("Lead / Head", (0, 0, 1), (.14, .12, .17), clay, "sphere")
        pairs = [("Torso", 33, 34, .19), ("Shoulders", 11, 12, .109), ("Hips", 23, 24, .105),
                 ("Left upper arm", 11, 13, .061), ("Left forearm", 13, 15, .048),
                 ("Right upper arm", 12, 14, .061), ("Right forearm", 14, 16, .048),
                 ("Left thigh", 23, 25, .083), ("Left shin", 25, 27, .062),
                 ("Right thigh", 24, 26, .083), ("Right shin", 26, 28, .062),
                 ("Left foot", 29, 31, .048), ("Right foot", 30, 32, .048)]
        for name, start, end, radius in pairs:
            part = mesh("Lead / " + name, (0, 0, 1), (radius, radius, .15), clay, "cylinder")
            part.rotation_mode = "QUATERNION"
            body.append((part, start, end, radius))

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 2
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 2
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 4
    width, height = evidence["width"], evidence["height"]
    scale = min(1, 480 / max(width, height))
    scene.render.resolution_x = max(2, round(width * scale / 2) * 2)
    scene.render.resolution_y = max(2, round(height * scale / 2) * 2)
    scene.render.resolution_percentage = 100
    fps = 25
    scene.render.fps = fps
    scene.frame_start, scene.frame_end = 1, max(1, round(evidence["duration"] * fps))
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = "//frames/frame-"
    ground = ground_level(camera, scene, samples, plan["cameraMode"])
    mesh("Ground", (0, 2, ground - .055), (24, 24, .055), floor, "box")
    for offset in range(-10, 16):
        mesh(f"Ground X {offset}", (offset, 3, ground + .002), (.006, 16, .002), grid, "box")
        mesh(f"Ground Y {offset}", (0, offset, ground + .002), (16, .006, .002), grid, "box")
    previous_depth = visible_scale(samples[0]["pose"], 4.4) if actors_visible else 4.4
    for sample in samples:
        frame = min(scene.frame_end, round(sample["t"] * fps) + 1)
        configure_camera(camera, sample["camera"], plan["cameraMode"])
        key(camera, frame, "location", "rotation_euler")
        key(camera.data, frame, "lens")
        if not head:
            continue
        pose = sample["pose"]
        previous_depth = .65 * previous_depth + .35 * visible_scale(pose, previous_depth)
        points = joints(camera, scene, pose, previous_depth)
        foot = lowest_foot(pose, points)
        if foot is not None:
            foot_z = points[foot].z
            slope = (foot_z - camera.location.z) / previous_depth
            if slope < -.08 and abs(foot_z - ground) < .24:
                depth = previous_depth + (ground - foot_z) / slope
                points = joints(camera, scene, pose, depth)
        points[33] = (points[11] + points[12]) / 2
        points[34] = (points[23] + points[24]) / 2
        head.location = ((points[7] + points[8]) / 2).lerp(points[0], .35)
        key(head, frame, "location")
        for part, start, end, radius in body:
            delta = points[end] - points[start]
            part.location = (points[start] + points[end]) / 2
            if delta.length > .001:
                part.rotation_quaternion = delta.to_track_quat("Z", "Y")
            part.scale = (radius, radius, max(.025, delta.length * .56))
            key(part, frame, "location", "rotation_quaternion", "scale")

    for index, action in enumerate(plan["actions"]):
        frame = min(scene.frame_end, round(action["at"] * fps) + 1)
        scene.timeline_markers.new(f"{index + 1} {action['label']}", frame=frame)
    scene["Camera assessment"] = plan["camera"]
    scene["Stage direction"] = plan["blocking"]
    scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=str(directory / "scene.blend"))
    bpy.ops.render.render(animation=True)


if __name__ == "__main__":
    plan_path, output_dir = sys.argv[sys.argv.index("--") + 1:]
    build(json.loads(Path(plan_path).read_text(encoding="utf-8")), Path(output_dir))
