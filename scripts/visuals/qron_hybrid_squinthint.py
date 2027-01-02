#!/usr/bin/env python3
"""Command-line entrypoint for AgentZ's hybrid QR generator."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from agentz.visuals.qron_hybrid_squinthint import *
from agentz.visuals.qron_hybrid_squinthint import main


if __name__ == "__main__":
    main()
