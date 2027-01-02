#!/usr/bin/env python3
"""Command-line entrypoint for AgentZ's sealed-sticky generator."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from agentz.visuals.authichain_sealed_sticky_v2 import *
from agentz.visuals.authichain_sealed_sticky_v2 import main


if __name__ == "__main__":
    main()
