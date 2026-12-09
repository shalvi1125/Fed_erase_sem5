"""Supervised training loop with per-epoch loss and accuracy."""

import time
from dataclasses import dataclass

import torch
from torch import nn
from torch.nn import functional

from federase.core.config import TrainingConfig
from federase.ml.datasets.medmnist_loader import Normalization, Split, iterate_batches

__all__ = ["EpochMetrics", "build_optimizer", "train_epochs", "train_one_epoch"]


@dataclass(frozen=True)
class EpochMetrics:
    """Training metrics of one epoch (computed on the fly, dropout and augmentation on)."""

    epoch: int
    loss: float
    accuracy: float
    num_samples: int
    seconds: float


def build_optimizer(model: nn.Module, config: TrainingConfig) -> torch.optim.Optimizer:
    """Create the configured optimizer over the model's parameters."""
    if config.optimizer == "adam":
        return torch.optim.Adam(
            model.parameters(), lr=config.learning_rate, weight_decay=config.weight_decay
        )
    return torch.optim.SGD(
        model.parameters(),
        lr=config.learning_rate,
        momentum=config.momentum,
        weight_decay=config.weight_decay,
    )


def train_one_epoch(
    model: nn.Module,
    split: Split,
    optimizer: torch.optim.Optimizer,
    *,
    epoch: int,
    batch_size: int,
    normalization: Normalization,
    device: torch.device,
    generator: torch.Generator,
    augment: bool,
) -> EpochMetrics:
    """Run one shuffled pass over ``split``; shuffling/augmentation draw from ``generator``."""
    model.train()
    started = time.perf_counter()
    loss_sum = 0.0
    correct = 0
    seen = 0
    for inputs, targets in iterate_batches(
        split,
        batch_size=batch_size,
        normalization=normalization,
        device=device,
        shuffle=True,
        augment=augment,
        generator=generator,
    ):
        optimizer.zero_grad(set_to_none=True)
        logits = model(inputs)
        loss = functional.cross_entropy(logits, targets)
        torch.autograd.backward(loss)
        optimizer.step()
        size = int(targets.shape[0])
        loss_sum += float(loss.detach()) * size
        correct += int((logits.detach().argmax(dim=1) == targets).sum())
        seen += size
    if seen == 0:
        raise ValueError("cannot train on an empty split")
    return EpochMetrics(epoch, loss_sum / seen, correct / seen, seen, time.perf_counter() - started)


def train_epochs(
    model: nn.Module,
    split: Split,
    config: TrainingConfig,
    *,
    normalization: Normalization,
    device: torch.device,
    generator: torch.Generator,
    augment: bool,
    epochs: int | None = None,
) -> list[EpochMetrics]:
    """Train with a fresh optimizer for ``epochs`` (default ``config.epochs``) epochs."""
    optimizer = build_optimizer(model, config)
    return [
        train_one_epoch(
            model,
            split,
            optimizer,
            epoch=epoch,
            batch_size=config.batch_size,
            normalization=normalization,
            device=device,
            generator=generator,
            augment=augment,
        )
        for epoch in range(1, (epochs or config.epochs) + 1)
    ]
