#!/usr/bin/env python3
"""SAPI5 TTS helper: reads text from --input-file, outputs base64 audio to stdout.
Completely offline. Uses Windows SAPI5 via win32com."""

import argparse
import base64
import sys
import os

try:
    from win32com.client import Dispatch
except ImportError:
    print("ERROR: pywin32 not installed. Run: pip install pywin32", file=sys.stderr)
    sys.exit(1)

# SAPI5 audio format type constants
# SAFT11kHz8BitMono=4, SAFT22kHz8BitMono=16, SAFT22kHz16BitMono=18,
# SAFT44kHz16BitMono=22, SAFT48kHz16BitMono=26
SVSFDefault = 0
SVSFlagsAsync = 1
SAPI_AUDIO_FORMAT = 22  # SAFT44kHz16BitMono — CD 音质
SSFMCreateForWrite = 3


def get_voice_index(voices, target_name):
    target_lower = target_name.lower()
    for i in range(voices.Count):
        desc = voices.Item(i).GetDescription()
        if target_lower in desc.lower():
            return i
    return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-file", required=True)
    parser.add_argument("--voice", default="Xiaoxiao")
    parser.add_argument("--rate", type=int, default=0)
    args = parser.parse_args()

    with open(args.input_file, "r", encoding="utf-8") as f:
        text = f.read()

    if not text.strip():
        print("LEN:0")
        print("DATA:")
        return

    speaker = Dispatch('SAPI.SpVoice')
    voices = speaker.GetVoices()

    idx = get_voice_index(voices, args.voice)
    voice_desc = voices.Item(idx).GetDescription()
    print(f"VOICE:{voice_desc}", file=sys.stderr)

    speaker.Voice = voices.Item(idx)
    speaker.Rate = max(-10, min(10, args.rate))

    # Redirect SAPI5 output to a file stream (WAV)
    tmp_wav = args.input_file + ".wav"
    try:
        stream = Dispatch('SAPI.SpFileStream')
        fmt = Dispatch('SAPI.SpAudioFormat')
        fmt.Type = SAPI_AUDIO_FORMAT
        stream.Format = fmt
        stream.Open(tmp_wav, SSFMCreateForWrite)
        speaker.AudioOutputStream = stream
        speaker.Speak(text, SVSFlagsAsync)
        speaker.WaitUntilDone(60000)
        stream.Close()

        with open(tmp_wav, "rb") as f:
            data = f.read()
        os.unlink(tmp_wav)
    except Exception as e:
        print(f"ERROR:{e}", file=sys.stderr)
        sys.exit(1)

    b64 = base64.b64encode(data).decode("ascii")
    print(f"LEN:{len(data)}")
    print(f"DATA:{b64}")


if __name__ == "__main__":
    main()