// Closed evidence product: no settlement until authenticated durable delivery is bound.
export const GALACTIC_EVIDENCE = {
  sku: "GALACTIC-001",
  description:
    "Reproducible NASA LCROSS spectrum provenance receipt; not a resource reserve claim. Public source verification remains free.",
  priceUsd: 0.01,
  priceAtomic: "10000",
  status: "pending_acceptance",
  answersPaidCalls: false,
  sources: [
    {
      url: "https://pds-geosciences.wustl.edu/lunar/lcross-e_l-mir1-2-raw-v1/lcro_0001/data/20091009113022_impact/nsp1/cal/lcross_nsp1_cal_20091009113021491.tab",
      sha256:
        "013c63b174900225b66b55d9ec27714057af0ee8f13178f49a7671e9610b727f",
      bytes: 1300,
    },
    {
      url: "https://pds-geosciences.wustl.edu/lunar/lcross-e_l-mir1-2-raw-v1/lcro_0001/data/20091009113022_impact/nsp1/cal/lcross_nsp1_cal_20091009113021491.lbl",
      sha256:
        "0f40f544024e98dcbdfc27e3b866a6727938b9a8486420e3d2c4f7f138ba0779",
      bytes: 2726,
    },
  ],
} as const;
