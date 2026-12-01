# /// script
# requires-python = ">=3.9,<3.13"
# dependencies = ["numpy==1.26.4", "scipy==1.13.1"]
# ///

"""Regenerate the Sherman Island benchmark independently via SciPy labeling."""

import hashlib
import json
from pathlib import Path

import numpy as np
import scipy
from scipy.ndimage import generate_binary_structure, label


ROOT = Path(__file__).resolve().parents[1]
SOURCE = (55, 60)
TARGET = (160, 60)


def connection_mask(heights, level, structure):
    components, _ = label(heights <= level, structure)
    source_component = components[SOURCE[1], SOURCE[0]]
    if not source_component:
        return np.zeros_like(heights, dtype=bool)
    return components == source_component


def threshold(heights, structure):
    levels = np.unique(heights[np.isfinite(heights)])
    row, column = TARGET[1], TARGET[0]
    if not connection_mask(heights, levels[-1], structure)[row, column]:
        raise ValueError("The reference target must connect at some level")

    low, high = 0, len(levels) - 1
    while low < high:
        middle = (low + high) // 2
        if connection_mask(heights, levels[middle], structure)[row, column]:
            high = middle
        else:
            low = middle + 1
    return float(levels[low])


def benchmark(heights, neighbors):
    structure = generate_binary_structure(2, 1 if neighbors == 4 else 2)
    target_level = threshold(heights, structure)
    water_levels = []
    for level in sorted({1.0, 1.14, 1.6, 2.0, round(target_level - 0.001, 3), target_level, 3.0}):
        mask = connection_mask(heights, level, structure)
        connected = int(np.count_nonzero(mask))
        water_levels.append(
            {
                "level": level,
                "connected": connected,
                "isolated": int(np.count_nonzero(heights <= level)) - connected,
                "maskSha256": hashlib.sha256(mask.astype(np.uint8).tobytes()).hexdigest(),
            }
        )
    return {"neighbors": neighbors, "targetLevel": target_level, "waterLevels": water_levels}


def main():
    raster = ROOT / "data" / "sherman-island.csv"
    heights = np.genfromtxt(raster, delimiter=",", missing_values="NA")
    reference = {
        "scipyVersion": scipy.__version__,
        "method": "scipy.ndimage.label on elevation <= water level masks",
        "dimensions": [heights.shape[1], heights.shape[0]],
        "source": SOURCE,
        "target": TARGET,
        "rasterSha256": hashlib.sha256(raster.read_bytes()).hexdigest(),
        "cases": [benchmark(heights, neighbors) for neighbors in (4, 8)],
    }
    destination = ROOT / "test" / "fixtures" / "sherman-island-scipy.json"
    destination.write_text(json.dumps(reference, indent=2) + "\n", encoding="ascii")
    print(f"Wrote {destination.name} using SciPy {scipy.__version__}.")


if __name__ == "__main__":
    main()
