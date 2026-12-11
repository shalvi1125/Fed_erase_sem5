# Client influence in FedAvg, and why subtracting it is approximate

## What is recorded

In FedAvg round `t`, the participating hospitals `P_t` each start from the global
weights `w_{t-1}`, train locally to `w_{c,t}`, and the server averages them by
sample count:

```
a_{c,t} = n_c / sum_{k in P_t} n_k                     (sum_c a_{c,t} = 1)
w_t     = sum_{c in P_t} a_{c,t} w_{c,t}
        = w_{t-1} + sum_{c in P_t} a_{c,t} (w_{c,t} - w_{t-1})
        = w_{t-1} + sum_{c in P_t} delta_{c,t}
```

Telescoping over rounds `1..T` gives the identity the tracker relies on:

```
w_T = w_0 + sum_{t=1..T} sum_{c in P_t} delta_{c,t}
```

`federase.ml.contribution.tracker.ContributionTracker` stores every
`delta_{c,t} = a_{c,t} (w_{c,t} - w_{t-1})` as a float32 tensor file with a SHA-256,
together with:
- the update's L2 norm and per-layer norms
- the sample count and the weight `a_{c,t}`
- the cosine to the round's aggregated update `w_t - w_{t-1}`
- references to the global checkpoints before and after the round
- a timestamp

The identity is exact in real arithmetic. In the implementation the only error
is rounding: the aggregate is computed in float64 and stored as float32, and so
are the deltas. `run_baselines` reports the measured reconstruction error
`max |w_0 + sum delta - w_T|`, and a test checks it.

## Why `w_T - sum_t delta_{target,t}` is not "the model without the target"

Removing a hospital's stored deltas undoes its *direct* contributions only.
Several things it influenced remain:

1. **Path dependence.** Every other hospital's later update
   `w_{c',s} - w_{s-1}` (`s > t`) was computed *starting from* a global model
   that already contained `delta_{target,t}`. Training is non-linear, so those
   updates would have been different without the target. Subtraction leaves
   them as they are.
2. **Weights.** The other clients' weights `a_{c',t} = n_{c'} / sum n` were
   normalised with the target's `n` in the denominator. After subtraction, the
   remaining deltas of each round sum with weights below 1, so the result is
   shrunk towards earlier models rather than renormalised.
3. **Non-convexity.** The target's updates moved the model into a region of
   the loss landscape that later updates built on. Subtracting a vector does not
   move it back to where training without the target would have gone.

So subtraction is a cheap approximation (no training, no communication). Its
quality is *measured*, never assumed: it is compared with an exact retrain
that excludes the target. None of the methods here proves deletion. They give
models whose behaviour is measured against that retrained reference.

## The baselines (`federase.ml.unlearning.baselines`)

| Method | What it does | When it equals the retrain |
|---|---|---|
| Full retrain | FedAvg from the same `w_0`, seeds and partitions, without the target | It *is* the reference |
| Subtraction | `w_T - sum_t delta_{target,t}` | Essentially never (see above) |
| Rollback | Load the last global checkpoint before the target's first round, then continue FedAvg without the target | See below |

**When rollback is exact.** The rollback checkpoint precedes the target's
first contribution. If the remaining clients then replay deterministically,
rollback reproduces the retrain exactly. In this simulation every client's
update is a deterministic function of the global weights, its own data and a
seed derived from `(seed, client, round)`, so rollback and retrain are
bit-identical. Rollback is cheaper by the rounds before the target joined.

In a real federation replays are not bit-identical (hardware, data changes,
non-deterministic kernels). Also, a target that took part from round 1 leaves
nothing to roll back to except `w_0`, i.e. a full retrain.

## Normalisation

Input normalisation constants are fixed when the federation starts, from the
summed per-channel moments of the *founding* hospitals (join round 1). A
hospital that joins later therefore has no influence on preprocessing.

If the target is a founder, the retrain recomputes the constants without it. If
it was the *only* founder (for example, the other founder was removed earlier),
the retrain is the federation as it would have run without it: the earliest
remaining hospitals found it (their moments set the constants), and the rounds
before they join are idle, so the model stays at `w_0` until then. Its cost
counts only the rounds in which someone trained.
Subtraction and rollback cannot change them; that residual influence is
recorded in each result's details.

## Measuring forgetting (`federase.ml.unlearning.metrics`)

Let `R` be the retrained reference, `D_c` the target's training samples (with
the labels it trained on, canaries included) and `T` the test split.

- **Utility:** test accuracy and loss on `T`.
- **Target accuracy:** `A(f) = mean_{(x,y) in D_c} [argmax f(x) = y]`.
- **Forgetting gap:** `G(f) = A(f) - A(R)`. 0 means the model fits the target's
  data no better than a model that never saw it; larger means residual
  memorisation. `G(original)` shows how much there was to forget. If it is
  close to 0, forgetting is not measurable on this target.
- **Canary success** (when canaries are on): `S(f)` is the fraction of test
  images whose true label is not the canary label `k` that `f` classifies as
  `k` once stamped with the trigger. The canary gap is `S(f) - S(R)`.
- **Distance to reference:** `||theta_f - theta_R||_2` over all parameters.

Canaries are an evaluation technique: synthetic, documented
(`federase.ml.datasets.canary`), applied only to the target's training
samples, and flagged as such in results.
