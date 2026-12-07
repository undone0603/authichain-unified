"""AgentZ workflow adapter for creating QRON Pro payment links.

The shared Stripe helper lives in agentz.core.stripe. This adapter is retained
for registry compatibility and remains fail-closed until the broker exists.
"""
from __future__ import annotations

import asyncio

from agentz.core.modes import ExecutionContext
from agentz.core.stripe import create_stripe_payment_link


def run(ctx: ExecutionContext) -> str:
    amount = 4900
    product_name = "QRON Pro"
    if ctx.mode == "dry-run" or str(ctx.mode) == "dry-run":
        ctx.step(
            f"dry-run: generate Stripe payment link for {product_name} at {amount} cents"
        )
        return "dry-run: qron_stripe"

    ctx.step(f"Generating {product_name} Stripe Payment Link at {amount} cents...")
    res = asyncio.run(create_stripe_payment_link(amount=amount, product_name=product_name))
    payment_link = res.get("url")
    ctx.step(f"Generated Link: {payment_link} (price={res.get('_price_id')})")

    return f"Link generated: {payment_link}"
