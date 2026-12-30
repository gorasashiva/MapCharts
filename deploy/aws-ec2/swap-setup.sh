#!/usr/bin/env bash
# One-time: 2 GB swap file on the instance (1.8 GB RAM, no swap by default), used only under memory pressure.
# Safe to run again: does nothing when /swapfile is already active.
#   ~/candl-platform/deploy/aws-ec2/swap-setup.sh
set -euo pipefail
size="${1:-2G}"
if swapon --show=NAME --noheadings | grep -qx /swapfile; then
  echo "swap already on: $(swapon --show --noheadings)"
else
  sudo fallocate -l "$size" /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi
# prefer RAM: swap only what is cold, keep the recorders and the site fast
printf 'vm.swappiness=10\nvm.vfs_cache_pressure=50\n' | sudo tee /etc/sysctl.d/99-candl-swap.conf >/dev/null
sudo sysctl -q --system
free -m
