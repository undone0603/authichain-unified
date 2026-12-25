// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import App from "./App";

describe("Open Evidence Pack", () => {
  it("explains the integrity-versus-truth boundary and its free local workflow", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: /Open Evidence Pack/i })).toBeInTheDocument();
    expect(screen.getByText(/Integrity is not truth/i)).toBeInTheDocument();
    expect(screen.getByText(/This browser implementation is a preview, not a claim of formal conformance/i)).toBeInTheDocument();
  });

  it("switches to the pack checker and requires an external digest pin only as an optional check", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /Check a pack/i }));
    expect(screen.getByRole("heading", { name: /Check an Evidence Pack/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Expected pack digest/i)).toBeInTheDocument();
  });

  it("allows a context-only note as a portable evidence artifact", () => {
    render(<App />);
    expect(screen.getByRole("button", { name: /Create and download \.epack/i })).toBeEnabled();
    expect(screen.queryByText(/Add at least one evidence file or a context note/i)).not.toBeInTheDocument();
  });
});
