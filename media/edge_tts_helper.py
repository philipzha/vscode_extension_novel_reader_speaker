#!/usr/bin/env python3
"""Edge TTS helper: reads text from --input-file, outputs base64 audio to stdout."""
import argparse, base64, sys, os
import edge_tts

async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-file", required=True, help="Path to temp file containing text to speak")
    parser.add_argument("--voice", default="zh-CN-XiaoxiaoNeural")
    parser.add_argument("--rate", type=float, default=1.0)
    args = parser.parse_args()

    with open(args.input_file, "r", encoding="utf-8") as f:
        text = f.read()

    rate_str = f"+{int((args.rate - 1) * 100)}%" if args.rate >= 1 else f"{int((args.rate - 1) * 100)}%"
    communicate = edge_tts.Communicate(text, args.voice, rate=rate_str)

    tmp_out = args.input_file + ".mp3"
    await communicate.save(tmp_out)

    with open(tmp_out, "rb") as f:
        data = f.read()
    os.unlink(tmp_out)

    b64 = base64.b64encode(data).decode("ascii")
    print(f"LEN:{len(data)}")
    print(f"DATA:{b64}")

if __name__ == "__main__":
    import asyncio
    asyncio.run(main())