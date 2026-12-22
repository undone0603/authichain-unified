#!/usr/bin/env python3
"""CLI entry point for bounded, reproducible public-data ingestion."""
from agentz.domains.public_data_ingest import main


if __name__ == "__main__":
    raise SystemExit(main())
