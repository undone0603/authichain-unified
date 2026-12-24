import type { Metadata } from "next";
import { notFound } from "next/navigation";
import DigitalLenticularQr from "@/components/DigitalLenticularQr";
import {
  canonicalDigitalLenticularResolveUrl,
  isDigitalLenticularObjectId,
} from "@/lib/digital-lenticular";

type PageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ title?: string; image?: string; issuer?: string }>;
};

function safeArtworkUrl(value?: string): string | undefined {
  if (!value) return undefined;
  const input = value.trim();
  if (input.startsWith("/") && !input.startsWith("//")) return input;
  try {
    const url = new URL(input);
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export async function generateMetadata({
  params,
  searchParams,
}: PageProps): Promise<Metadata> {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!isDigitalLenticularObjectId(id)) return { title: "Living QR reveal" };
  const title = query.title?.trim().slice(0, 100) || "AuthiChain Living QR";
  return {
    title: title + " | Digital reveal",
    description:
      "Reveal an existing AuthiChain Living QR and check its signed presentation.",
    robots: { index: false, follow: false },
  };
}

export default async function DigitalLenticularPage({
  params,
  searchParams,
}: PageProps) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!isDigitalLenticularObjectId(id)) notFound();

  const title = query.title?.trim().slice(0, 100) || "AuthiChain Living QR";
  const issuerLabel = query.issuer?.trim().slice(0, 80) || undefined;
  const frontImageUrl = safeArtworkUrl(query.image);
  const resolveUrl = canonicalDigitalLenticularResolveUrl(id);

  return (
    <DigitalLenticularQr
      objectId={id}
      resolveUrl={resolveUrl}
      title={title}
      issuerLabel={issuerLabel}
      frontImageUrl={frontImageUrl}
    />
  );
}
