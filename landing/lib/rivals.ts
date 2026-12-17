export const products = [
  {
    id: "avc",
    name: "AI Video Cataloger",
    sources: [["github.com", "https://github.com/coderoadpl/ai-video-cataloger"]],
  },
  {
    id: "peakto",
    name: "Peakto",
    sources: [
      ["cyme.io/peakto", "https://cyme.io/peakto/"],
      ["cyme.io/pricing", "https://cyme.io/en/pricing/"],
    ],
  },
  {
    id: "invenio",
    name: "Invenio",
    sources: [
      ["getinvenio.com", "https://getinvenio.com/"],
      ["App Store", "https://apps.apple.com/us/app/invenio-video-photo-search/id6757915546?mt=12"],
    ],
  },
  {
    id: "jumper",
    name: "Jumper",
    sources: [
      ["getjumper.io", "https://getjumper.io/"],
      ["getjumper.io/pricing", "https://getjumper.io/pricing"],
    ],
  },
] as const;

export type Product = (typeof products)[number];
export type ProductId = Product["id"];
export type RivalId = Exclude<ProductId, "avc">;

export const rivalIds: readonly RivalId[] = ["peakto", "invenio", "jumper"];

export function product(id: ProductId): Product {
  const found = products.find((item) => item.id === id);
  if (!found) throw new Error(`Unknown product ${id}`);
  return found;
}

export function isRival(value: string): value is RivalId {
  return rivalIds.some((id) => id === value);
}
