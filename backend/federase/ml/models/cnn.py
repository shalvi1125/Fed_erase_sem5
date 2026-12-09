"""Small CNN for 28x28 MedMNIST images.

Uses GroupNorm instead of BatchNorm: GroupNorm has no running statistics, so a
FedAvg average of client weights is a complete model (BatchNorm's per-client
running means/variances would not average meaningfully). Global average pooling
is a plain ``mean`` (deterministic on every device) so any input size works.
"""

from torch import Tensor, nn

from federase.core.config import ModelConfig

__all__ = ["SmallCNN", "build_model", "count_parameters"]


def _groups(channels: int) -> int:
    return next(groups for groups in (8, 4, 2, 1) if channels % groups == 0)


def _conv_block(in_channels: int, out_channels: int) -> list[nn.Module]:
    return [
        nn.Conv2d(in_channels, out_channels, kernel_size=3, padding=1, bias=False),
        nn.GroupNorm(_groups(out_channels), out_channels),
        nn.ReLU(inplace=True),
    ]


class SmallCNN(nn.Module):
    """Three conv stages (``width``, ``2*width``, ``4*width`` channels), GAP, dropout, linear."""

    def __init__(
        self, in_channels: int, num_classes: int, width: int = 16, dropout: float = 0.2
    ) -> None:
        """Build the network."""
        super().__init__()
        self.features = nn.Sequential(
            *_conv_block(in_channels, width),
            *_conv_block(width, width),
            nn.MaxPool2d(2),
            *_conv_block(width, 2 * width),
            *_conv_block(2 * width, 2 * width),
            nn.MaxPool2d(2),
            *_conv_block(2 * width, 4 * width),
        )
        self.dropout = nn.Dropout(dropout)
        self.head = nn.Linear(4 * width, num_classes)

    def forward(self, x: Tensor) -> Tensor:
        """Return class logits for a ``(B, C, H, W)`` batch."""
        pooled = self.features(x).mean(dim=(2, 3))
        logits: Tensor = self.head(self.dropout(pooled))
        return logits


def build_model(config: ModelConfig, in_channels: int, num_classes: int) -> SmallCNN:
    """Instantiate the configured architecture."""
    return SmallCNN(in_channels, num_classes, width=config.width, dropout=config.dropout)


def count_parameters(model: nn.Module) -> int:
    """Number of trainable parameters."""
    return sum(parameter.numel() for parameter in model.parameters() if parameter.requires_grad)
