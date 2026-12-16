#!/usr/bin/env python3
"""Render the evidence-based SponsorBlockTV architecture support report."""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path


def cell(value: object) -> str:
    return str(value if value is not None else "—").replace("|", "\\|").replace("\n", " ")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--matrix", required=True, type=Path)
    parser.add_argument("--validation-dir", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--release-result", type=Path)
    args = parser.parse_args()

    matrix = json.loads(args.matrix.read_text(encoding="utf-8"))
    validations = []
    if args.validation_dir.is_dir():
        for path in sorted(args.validation_dir.glob("*.json")):
            validations.append(json.loads(path.read_text(encoding="utf-8")))
    release = None
    if args.release_result and args.release_result.is_file():
        release = json.loads(args.release_result.read_text(encoding="utf-8"))

    groups = matrix["build_groups"]
    counts = Counter(group["build_status"] for group in groups)
    unique_arches = matrix["package_architectures"]
    built_arches = sorted(
        {group["package_architecture"] for group in groups if group["build_status"] == "PASS"}
    )
    unverified = [
        group
        for group in groups
        if group.get("test_status") not in ("emulated-runtime-PASS", "real-router-PASS")
    ]

    lines = [
        "# SponsorBlockTV Architecture Support Report",
        "",
        "> Báo cáo dựa trên bằng chứng build/test hiện có. Discovery không được tính là hỗ trợ production.",
        "",
        "## Tổng quan",
        "",
        f"- Nguồn discovery: {matrix['source']}",
        f"- Firmware đã quét: {', '.join(matrix['firmware_versions'])}",
        f"- Package architectures chính thức duy nhất: **{len(unique_arches)}**",
        f"- Build groups (firmware + package architecture + ABI/toolchain): **{len(groups)}**",
        f"- Build PASS: **{counts['PASS']}**",
        f"- Build FAIL/blocked: **{counts['FAIL'] + counts['blocked']}**",
        f"- Package architectures có ít nhất một build PASS: **{len(built_arches)}**",
        f"- Emulated runtime PASS: **{matrix['summary'].get('emulated_runtime_pass', 0)}**",
        f"- Real router PASS: **{matrix['summary'].get('real_router_pass', 0)}**",
        "",
        "## Package architectures phát hiện",
        "",
        ", ".join(unique_arches),
        "",
        "## SDK và trạng thái build",
        "",
        "| Firmware | Package architecture | Manager | Target SDK đại diện | SDK | Build | Test | Release |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for group in groups:
        sdk = group["sdk"]
        lines.append(
            "| "
            + " | ".join(
                cell(value)
                for value in (
                    group["firmware_version"],
                    group["package_architecture"],
                    group["package_manager"],
                    f"{group['representative_target']}/{group['representative_subtarget']}",
                    sdk.get("filename") or sdk.get("status"),
                    group["build_status"],
                    group["test_status"],
                    group["release_status"],
                )
            )
            + " |"
        )

    lines += ["", "## Gói đã tạo và ABI native", ""]
    if not validations:
        lines.append("Chưa có artifact vượt static validation trong lần chạy này.")
    for report in validations:
        lines += [
            f"### {report['artifact']}",
            "",
            f"- SHA256: {report['sha256']}",
            f"- Kích thước: {report['bytes']} bytes",
            f"- Package manager / architecture: {report['package_manager']} / {report['package_architecture']}",
            f"- Rust engine ELF: {json.dumps(report['engine_elf'], sort_keys=True)}",
            f"- Build: {report['build']}; static validation: {report['static_validation']}",
            f"- Emulated runtime: {report['emulated_runtime']}; real router: {report['real_router']}",
            f"- Cài mới/nâng cấp: {report['install_upgrade']}; HTTPS/TLS: {report['https_tls']}",
            f"- Chữ ký: {report['signature']}; release: {report['release']}",
            "",
            "| ABI id | ELF | DT_NEEDED | Module SHA256 |",
            "|---|---|---|---|",
        ]
        for module in report["native_modules"]:
            lines.append(
                "| "
                + " | ".join(
                    (
                        cell(module["abi_id"]),
                        cell(json.dumps(module["elf"], sort_keys=True)),
                        "<br>".join(cell(item) for item in module["needed"]),
                        cell(module["sha256"]),
                    )
                )
                + " |"
            )
        lines.append("")

    lines += [
        "## Kiểm thử",
        "",
        "- Bộ chọn ABI kiểm tra package architecture, ELF class, endianness, toàn bộ DT_NEEDED và ABI đang được map trong tiến trình ucode.",
        "- Trường hợp không có ABI, thiếu thư viện, sai kiến trúc hoặc nhiều ABI cùng khớp đều fail-closed.",
        "- Build PASS và static validation PASS không được suy diễn thành tương thích production.",
        "",
        "## Feed, chữ ký và GitHub Release",
        "",
    ]
    if release:
        lines.append(f"- Kết quả staging: {json.dumps(release, sort_keys=True)}")
    else:
        lines += [
            "- Chưa tạo stable release.",
            "- Chưa cập nhật package-feed.json, OPKG/APK indexes hoặc GitHub assets từ kết quả sandbox này.",
            "- Không private key nào được sao chép vào source/artifact.",
            "- Publish gate giữ trạng thái đóng cho đến khi cài mới, nâng cấp, HTTPS/TLS và runtime được xác minh.",
        ]

    lines += [
        "",
        "## Kiến trúc chưa được xác minh",
        "",
        "| Firmware | Architecture | Build | Lý do/chứng cứ còn thiếu |",
        "|---|---|---|---|",
    ]
    for group in unverified:
        reason = group.get("reason") or (
            "chưa có emulated runtime hoặc real-router PASS"
            if group["build_status"] == "PASS"
            else "chưa chạy build bằng SDK tương ứng"
        )
        lines.append(
            f"| {cell(group['firmware_version'])} | {cell(group['package_architecture'])} | "
            f"{cell(group['build_status'])} | {cell(reason)} |"
        )

    lines += [
        "",
        "## Kết luận phát hành",
        "",
        "Không tuyên bố hỗ trợ toàn bộ CPU. Chỉ các dòng có bằng chứng runtime bắt buộc mới đủ điều kiện vào stable; những dòng còn lại tiếp tục được giữ trong ma trận để build/test tự động ở các lần sau.",
        "",
    ]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text("\n".join(lines), encoding="utf-8")
    print(
        f"report: {args.output}; detected={len(unique_arches)} "
        f"build_pass={counts['PASS']} unverified={len(unverified)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
