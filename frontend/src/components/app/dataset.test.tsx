import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MotionGlobalConfig } from "framer-motion";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { __resetSessionForTests, type SessionResponse, startSession } from "@/lib/auth/session";
import { json, mockFetch, requests, session } from "@/test/fetch";

import { DatasetPanel, firstSentence } from "./dataset";

// Test fixture shaped like GET /datasets/{dataset}/preview (two classes, one tiny image each).
const PIXEL = "data:image/png;base64,iVBORw0KGgo=";
const PREVIEW = {
  name: "pathmnist",
  title: "PathMNIST",
  description: "The PathMNIST is based on a prior study for predicting survival. It has 9 tissue types.",
  license: "CC BY 4.0",
  task: "multi-class",
  channels: 3,
  image_size: 28,
  split_sizes: { train: 89996, val: 10004, test: 7180 },
  examples_from: "official test split",
  classes: [
    { index: 0, name: "adipose", train_count: 9366, examples: [PIXEL, PIXEL] },
    { index: 1, name: "background", train_count: 9509, examples: [PIXEL] },
  ],
};

function renderPanel(props: Parameters<typeof DatasetPanel>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DatasetPanel {...props} />
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  __resetSessionForTests();
  startSession(session() as SessionResponse);
});

describe("DatasetPanel", () => {
  it("shows real example images per class, the run's class shares and each hospital's slice", async () => {
    mockFetch(() => json(PREVIEW));
    const { container } = renderPanel({
      name: "pathmnist",
      info: {
        name: "pathmnist",
        classNames: ["adipose", "background"],
        channels: 3,
        imageSize: 28,
        trainSamples: 9000,
        valSamples: 900,
        testSamples: 7180,
        classCounts: [3000, 6000],
        hospitals: 2,
        rounds: 5,
        localEpochs: 1,
        batchSize: 64,
        learningRate: 0.01,
        optimizer: "sgd",
        model: "cnn",
      },
      shares: [
        { clientId: "hospital_a", numSamples: 6000, classCounts: [], joinRound: 1, valSamples: 600 },
        { clientId: "hospital_b", numSamples: 3000, classCounts: [], joinRound: 3, valSamples: 300 },
      ],
      label: (id) => (id === "hospital_a" ? "Hospital A" : "Hospital B"),
    });
    expect(await screen.findByText("PathMNIST")).toBeTruthy();
    expect(requests[0]!.url).toContain("/datasets/pathmnist/preview");
    expect(screen.getByText("The PathMNIST is based on a prior study for predicting survival.")).toBeTruthy();
    expect(container.querySelectorAll("img").length).toBe(3);
    // Shares come from the run (fl.dataset), not the full dataset's counts.
    expect(screen.getByText("33.3%")).toBeTruthy();
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText("9,000 training images in this run")).toBeTruthy();
    expect(screen.getByText(/Hospital B · 3,000 · joins round 3/)).toBeTruthy();
  });

  it("says the dataset is not downloaded yet when the API has none", async () => {
    mockFetch(() => json({ detail: { code: "not_found", message: "dataset not found" } }, 404));
    renderPanel({ name: "pathmnist" });
    expect(await screen.findByText("Dataset not downloaded yet")).toBeTruthy();
  });
});

describe("firstSentence", () => {
  it("keeps only the first sentence", () => {
    expect(firstSentence("One. Two.")).toBe("One.");
    expect(firstSentence("No full stop")).toBe("No full stop");
  });
});

describe("DatasetPanel for a hospital admin", () => {
  beforeEach(() => {
    __resetSessionForTests();
    startSession(session() as SessionResponse);
  });

  it("shows only the hospital's own slice and the rest of the run as other hospitals", async () => {
    mockFetch(() => json(PREVIEW));
    renderPanel({
      name: "pathmnist",
      info: {
        name: "pathmnist",
        classNames: [],
        channels: 3,
        imageSize: 28,
        trainSamples: 20000,
        valSamples: null,
        testSamples: null,
        classCounts: [],
        hospitals: 3,
        rounds: 8,
        localEpochs: null,
        batchSize: null,
        learningRate: null,
        optimizer: null,
        model: null,
      },
      shares: [{ clientId: "hospital_c", numSamples: 5750, classCounts: [], joinRound: 3, valSamples: null }],
      label: () => "Your hospital",
    });
    expect(await screen.findByText(/Your hospital · 5,750 · joins round 3/)).toBeTruthy();
    expect(screen.getByText(/Other hospitals · 14,250/)).toBeTruthy();
  });
});
