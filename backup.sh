#!/bin/bash
# Backup rápido del proyecto con Git

cd /home/artepi/art-rating || exit 1

# Añade todos los cambios
git add -A

# Crea un commit con fecha y hora
git commit -m "Backup automático $(date +%F_%H-%M-%S)" || echo "No hay cambios que guardar."
