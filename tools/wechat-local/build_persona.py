"""Build an offline draft from this deployment's chat exporter, using only verified self text."""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from wechat_skill_distill.models import ChatMessage
from wechat_skill_distill.skills import generate_skill_texts


def select_self_messages(data: dict) -> tuple[list[ChatMessage], dict]:
    raw_messages = data.get("messages") if isinstance(data, dict) else None
    if not isinstance(raw_messages, list):
        raise ValueError("输入必须是聊天导出工具生成的 JSON，且包含 messages 数组。")
    selected = []
    skipped = Counter()
    identities = set()
    seen = set()
    provenance = []
    for row_index, row in enumerate(raw_messages):
        if not isinstance(row, dict):
            skipped["invalid_row"] += 1
            continue
        if row.get("is_self") is not True:
            skipped["other_sender" if row.get("is_self") is False else "unknown_sender"] += 1
            continue
        username = row.get("sender_username")
        if row.get("sender_status") != "resolved" or not isinstance(username, str) or not username:
            skipped["unresolved_self"] += 1
            continue
        identities.add(username)
        # Quoted/forwarded messages can contain somebody else's words. The first
        # deployment deliberately uses original plain text only.
        type_code = row.get("type_code")
        if not isinstance(type_code, int) or isinstance(type_code, bool) or type_code & 0xFFFF != 1:
            skipped["non_plain_text"] += 1
            continue
        content = row.get("content")
        if not isinstance(content, str) or not content.strip():
            skipped["empty_content"] += 1
            continue
        try:
            when = datetime.strptime(str(row.get("time", "")), "%Y-%m-%d %H:%M:%S").replace(
                tzinfo=ZoneInfo("Asia/Shanghai")
            )
        except ValueError:
            skipped["invalid_time"] += 1
            continue
        server_id = row.get("server_id")
        stable_key = ("server", str(server_id)) if server_id not in (None, "", 0, "0") else None
        if stable_key and stable_key in seen:
            skipped["duplicate_server_id"] += 1
            continue
        if stable_key:
            seen.add(stable_key)
        # Construct ChatMessage directly: the upstream WeFlow loader collapses
        # internal newlines, which would change the measured multiline habit.
        selected.append(ChatMessage(
            local_id=len(selected) + 1,
            timestamp=when.isoformat(),
            date=when.date().isoformat(),
            sender_name="我",
            user_id="me",
            message_type="文本消息",
            content=content.strip(),
        ))
        provenance.append({
            "source_row": row_index,
            "source_db": row.get("source_db"),
            "local_id": row.get("local_id"),
            "server_id": server_id,
            "content_sha256": hashlib.sha256(content.strip().encode("utf-8")).hexdigest(),
        })
    if len(identities) > 1:
        raise ValueError("文件将多个不同账号标为本人，已停止，避免混合不同人的表达。")
    if not selected:
        raise ValueError("没有可靠识别的本人纯文字消息；请先核对导出文件的发送者身份。")
    return selected, {
        "raw_messages": len(raw_messages),
        "selected_self_text": len(selected),
        "skipped": dict(skipped),
        "sample_scope": "resolved self messages with plain-text type_code only",
        "provenance": provenance,
    }


def build_draft(input_path: Path, out_dir: Path) -> dict:
    input_bytes = input_path.read_bytes()
    data = json.loads(input_bytes.decode("utf-8-sig"))
    messages, report = select_self_messages(data)
    skill = generate_skill_texts(messages, include_memory=False)["me"]
    header = (
        "个人微信表达 Prompt 草稿\n\n"
        "本文件由本机文字样本统计与项目默认模板组成，尚未由本人校准。"
        "默认场景建议不等于样本已证明的个人习惯；不得据此补充个人经历或承诺。"
        "本次只分析可靠识别的本人纯文字，没有调用模型 API，也未发送微信消息。\n\n"
    )
    report.update({
        "input_file": str(input_path.resolve()),
        "input_sha256": hashlib.sha256(input_bytes).hexdigest(),
        "generated_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(),
        "network_used": False,
        "review_status": "draft_requires_owner_review",
    })
    out_dir.mkdir(parents=True, exist_ok=False)
    (out_dir / "my-wechat-prompt.txt").write_text(header + skill, encoding="utf-8")
    (out_dir / "my-wechat-style.skill").write_text(skill, encoding="utf-8")
    (out_dir / "manifest.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="从聊天导出 JSON 离线生成本人微信 Prompt 草稿")
    parser.add_argument("input", type=Path)
    parser.add_argument("--out-dir", required=True, type=Path)
    args = parser.parse_args()
    report = build_draft(args.input, args.out_dir)
    print(f"已生成草稿：{args.out_dir.resolve()}")
    print(f"本人纯文字：{report['selected_self_text']}；原始消息：{report['raw_messages']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
