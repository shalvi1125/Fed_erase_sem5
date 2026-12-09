# The FedErase method

FedErase removes one hospital's influence from a FedAvg model in three steps:
calibrated subtraction, repair and verification. When verification fails, a
resource-aware policy escalates to a costlier strategy. Everything below is
**approximate unlearning: measured, not proven.**

Code: `backend/federase/ml/unlearning/{fed_erase,repair,verification,orchestrator}.py`
and `backend/federase/ml/resources/{simulator,policy}.py`. Notation follows
[influence.md](influence.md).

## 1. Stored influence

During training the contribution tracker stores every client's weighted update
`delta_{c,t} = a_{c,t} (w_{c,t} - w_{t-1})`, so that `w_T = w_0 + sum_t sum_c delta_{c,t}`.
FedErase loads the target's records (SHA-256 checked) and accumulates

    D = sum_t delta_{target,t}        (float64, per parameter)

Event: `unlearn.influence_loaded` (rounds, records, bytes read).

## 2. Calibrated subtraction

Naive subtraction returns `w_T - D`. It removes the target's *direct* updates
but not their *indirect* effect: every later update of every other hospital was
computed from weights the target had already moved. On the Prompt 2 demo, naive
subtraction dropped test accuracy from 0.768 to 0.446 and ended barely closer to
the retrained reference than the original model (L2 distance 1.547 vs 1.553).

FedErase instead picks a scale `s_l` in `[0, 1]` per layer (module: a conv,
norm or linear layer together with its bias):

    w' = w_T - sum_l s_l D_l

The scales come from a greedy line search over `fed_erase.scale_grid`:

1. Score the original on the **remaining hospitals' validation data**. The
   official validation split is partitioned per hospital with each hospital's
   training class shares. FedErase uses the union of the non-target parts. The
   target's training and validation data are never read.
2. Visit layers from the output towards the input. For each, try the grid from
   the largest scale down. Keep the first scale whose model stays at or above
   `original - max_val_accuracy_drop`. Later layers are scored with the earlier
   choices already applied.
3. `0` must be in the grid, so every layer has a feasible choice (keep it).

Event: `unlearn.step` per layer (scale, validation accuracy, evaluations).

What this does and does not do:
- The search can only see **utility on the remaining hospitals**. It cannot see
  forgetting, because that would need the target's data. Removing as much of `D`
  as the utility budget allows is a heuristic for "forget as much as possible".
  Verification measures forgetting afterwards.
- It is greedy. Each layer is decided once, so the result depends on the visit
  order and the grid. It is not an optimum.
- `s = 1` everywhere is naive subtraction. When naive subtraction already stays
  within the budget, FedErase keeps it.
- Cost: about `layers x grid` forward passes over the validation union. On a CPU
  with a small model this can take longer than rolling back a few rounds (see
  the acceptance results).

## 3. Repair

Repair runs FedAvg rounds with the remaining hospitals only, starting from `w'`
(`repair.py`). Client seeds are fresh per attempt (`derive_seed(seed, "repair", tag)`).
Before each round, accuracy on the same validation union is checked. Repair stops
once it reaches `repair.recovery_fraction x original`, so a model that already
recovered costs no rounds. The policy sets the maximum number of rounds.

Compression: when the slowest remaining uplink is below `min_bandwidth_mbps`,
clients upload float16 update deltas. These are lossy and count as half the
upload bytes. Compression is used only in repair rounds. Rollback and retrain
stay uncompressed so their exactness (bitwise identical to retraining when the
target joined late) is preserved.

Event: `repair.round` per round (validation accuracy, bytes).

Normalisation stays the federation's founding statistics. If the target was a
founder, those statistics include its channel moments, and the result records
`normalization_includes_target: true`. Retrain and rollback recompute them.

## 4. Verification

`verification.py` measures the candidate and the retrained reference with the
Prompt 2 metrics and applies thresholds from the policy YAML. The forgetting and
canary metrics need the target's samples: the evaluation harness reads them, the
unlearning methods never do. All checks must pass:

| check | rule | catches |
|---|---|---|
| utility | `acc_test(reference) - acc_test(candidate) <= max_utility_drop` | a model damaged by removal |
| forgetting | `abs(acc_target(candidate) - acc_target(reference)) <= max_forgetting_gap` | residual memorisation, and over-forgetting (unusually low accuracy is itself a membership signal) |
| canary | `canary(candidate) - canary(reference) <= max_canary_gap` (canaries only) | memorised synthetic triggers |
| distance | `norm(candidate - reference) / norm(original - reference) <= max_distance_ratio` | parameters still far from a model that never saw the target |

Event: `verify.metrics`.

**Caveat:** the reference is a full retrain without the target, the most
expensive strategy. It is computed here to *measure* the cheaper ones, as a
research harness does. A deployment that could not afford it would need a
different reference (e.g. a periodically retrained shadow model) or
reference-free checks. Passing means the measured behaviour is within the
configured tolerances of a model that never saw the target. It is not proof of
deletion.

## 5. Escalation ladder

`orchestrator.py` walks: **FedErase -> extra repair -> rollback + continue -> full retrain**.

- Each attempt writes a new model version (checkpoint + state SHA-256) with
  status `rejected` unless it passes. The first version that passes becomes
  `active`, and the previous active version (the original, v0) becomes
  `superseded`.
- If the last rung fails, **nothing is promoted**: the original stays active and
  the result says `not_promoted`. Original checkpoints and stored deltas are
  only read (tested byte-for-byte).
- Extra repair continues from the FedErase model, runs all its rounds and has
  no early stop.
- Rollback restores the last checkpoint before the target joined and replays
  the remaining rounds without it. It is unavailable when the target was a
  founder (reason `ROLLBACK_UNAVAILABLE_TARGET_IS_FOUNDER`).
- Retrain is identical to the deterministic verification reference, so the
  ladder reuses that model and reports its cost (`reused_verification_reference`).

Events: `policy.decided`, `model.version_created`, `escalation.triggered`
(from, to, failed checks, reason codes).

## 6. Resource-aware policy

`resources/simulator.py` loads **simulated** per-hospital profiles from YAML
(compute, memory, bandwidth, latency, reliability, battery). They are not
measurements, and they do not slow training down. They feed the policy and an
estimate of network time per round: max over participants of
`latency + bytes x 8 / bandwidth`. The policy sees the remaining hospitals'
bottleneck: minimum of each resource, maximum latency.

`resources/policy.py` is rule-based. Every threshold is in the policy YAML
(`experiments/configs/policy/*.yaml`), validated strictly, and none are
hard-coded:

- First rung: FedErase, with repair rounds chosen by urgency (`low` / `normal` / `high`).
- Any constrained resource (below a `min_*` or above `max_latency_ms`) caps
  repair rounds at `constrained_max_repair_rounds`.
- Low bandwidth turns on compression.
- On failure: next rung. A distance failure skips extra repair, since more
  FedAvg steps from the subtracted model rarely move it back towards the
  reference. Rollback is skipped when unavailable. After retrain the ladder is exhausted.
- Every decision carries **reason codes**, e.g. `URGENCY_NORMAL`,
  `LOW_BANDWIDTH_COMPRESS`, `FAILED_DISTANCE`, `DISTANCE_FAILURE_SKIPS_REPAIR`,
  `ESCALATE_ROLLBACK`.

These rules and thresholds are **configurable heuristics, not proven optimal**.
The defaults were set before the Prompt 3 acceptance runs and not tuned on them.

## 7. Cost accounting

| method | rounds | bytes communicated | storage read |
|---|---|---|---|
| FedErase | repair rounds run | rounds x remaining clients x (model + upload) | final checkpoint + target's deltas |
| extra repair | rounds run | same formula | 0 (continues in memory) |
| rollback | replayed rounds | participants x (model + model) per round | rollback checkpoint |
| retrain | all rounds | participants x (model + model) per round | initial checkpoint |

Upload is half the model size when compressed. Wall time is measured on this
machine's CPU. Simulated network time is reported separately and is not added
to wall time.
