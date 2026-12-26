#!/usr/bin/env python3
"""Execute one already-reserved TinyFish run through the bounded spend adapter."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from agentz.integrations.tinyfish_spend_executor import main


if __name__ == "__main__":
    raise SystemExit(main())
