import json
import os
import sys
import unicodedata


def norm(text: str) -> str:
    text = unicodedata.normalize("NFD", str(text or ""))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Mn")
    return text.lower().replace("đ", "d").strip()


def resolve_voice(tts, requested: str, presets):
    target = norm(requested or "Hai Dang")
    if presets:
        # 1. Exact ID match
        for desc, vid in presets:
            if norm(vid) == target:
                return tts.get_preset_voice(vid), str(desc or vid)
        # 2. Substring match on description or ID (e.g., "Hải Đăng - Nam - Bắc")
        for desc, vid in presets:
            if target and (target in norm(desc) or target in norm(vid)):
                return tts.get_preset_voice(vid), str(desc or vid)
        # 3. Fallback to Hai Dang if requested was empty/unknown
        for desc, vid in presets:
            if "hai dang" in norm(desc) or "hai dang" in norm(vid):
                return tts.get_preset_voice(vid), str(desc or vid)
        # 4. First available preset
        desc, vid = presets[0]
        return tts.get_preset_voice(vid), str(desc or vid)
    return requested or "Hải Đăng", requested or "Hải Đăng"


def main():
    if len(sys.argv) < 2:
        raise SystemExit("Usage: vieneu-worker.py <install|voices|synthesize> [payload.json]")

    cmd = sys.argv[1]
    from vieneu import Vieneu

    tts = Vieneu()
    raw_presets = tts.list_preset_voices() or []
    presets = []
    for item in raw_presets:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            presets.append((str(item[0]), str(item[1])))
        elif isinstance(item, dict):
            vid = str(item.get("id") or item.get("voice_id") or item.get("name") or "")
            desc = str(item.get("description") or item.get("name") or vid)
            if vid:
                presets.append((desc, vid))
        else:
            s = str(item)
            presets.append((s, s))

    if cmd in ("install", "voices"):
        _, default_label = resolve_voice(tts, "Hải Đăng", presets)
        default_id = ""
        for desc, vid in presets:
            if "hai dang" in norm(desc) or "hai dang" in norm(vid):
                default_id = vid
                break
        if not default_id and presets:
            default_id = presets[0][1]
        print(json.dumps({
            "ok": True,
            "defaultVoiceId": default_id,
            "defaultVoiceLabel": default_label,
            "voices": [{"id": vid, "label": desc} for desc, vid in presets]
        }, ensure_ascii=False))
        return

    if cmd == "synthesize":
        payload_path = sys.argv[2]
        with open(payload_path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        items = payload.get("items") or []
        voice_cache = {}
        labels = {}
        for item in items:
            vreq = str(item.get("voice") or "Hải Đăng")
            if vreq not in voice_cache:
                voice_cache[vreq] = resolve_voice(tts, vreq, presets)
            voice_obj, voice_label = voice_cache[vreq]
            text = str(item.get("text") or "").strip()
            out_path = str(item.get("output") or "")
            if not text or not out_path:
                continue
            os.makedirs(os.path.dirname(out_path), exist_ok=True)
            audio = tts.infer(text=text, voice=voice_obj)
            tts.save(audio, out_path)
            labels[str(item.get("id", ""))] = voice_label
        print(json.dumps({"ok": True, "labels": labels}, ensure_ascii=False))
        return

    raise SystemExit(f"Unknown command: {cmd}")


if __name__ == "__main__":
    main()
