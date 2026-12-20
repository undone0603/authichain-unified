// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import App from "./App";

describe("Open Evidence Envelope", () => {
  it("explains the boundary between integrity and truth", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: /Open Evidence Envelope/i })).toBeInTheDocument();
    expect(screen.getByText(/Integrity is not truth/i)).toBeInTheDocument();
    expect(screen.getByText(/No account, payment, blockchain, or evidence upload required/i)).toBeInTheDocument();
  });

  it("switches to the envelope checker", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /Check an envelope/i }));
    expect(screen.getByRole("heading", { name: /Check an evidence envelope/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Trusted signer fingerprint/i)).toBeInTheDocument();
  });

  it("keeps packet creation gated until a signing identity exists", () => {
    render(<App />);
    expect(screen.getByRole("button", { name: /Create and download the evidence envelope/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Create a new Ed25519 key/i })).toBeInTheDocument();
  });
});
