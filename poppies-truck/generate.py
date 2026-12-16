"""Diffuseur de parfum en forme de camion avec emplacement LED.

Deux pièces :
  - base.stl   : châssis + cabine + roues, avec logement LED/pile en dessous
  - remorque.stl : capot de remorque ajouré qui s'emboîte sur la base,
                   avec une fente sur le dessus pour glisser la carte parfumée.

Toutes les cotes sont en mm et réglables ci-dessous.
Usage : python3 generate.py   (nécessite : pip install manifold3d numpy trimesh)
"""
from manifold3d import Manifold
import numpy as np
import trimesh

# ---------------- Paramètres ----------------
# Carte parfumée (posée en longueur dans la remorque)
CARTE_L, CARTE_H, CARTE_EP = 120, 75, 2.0
# Remorque (intérieur)
REM_L = CARTE_L + 6          # longueur intérieure
REM_W = 30                   # largeur intérieure
REM_H = CARTE_H + 6          # hauteur intérieure
PAROI = 2.0
JEU = 0.3                    # jeu d'emboîtement capot/base
# Châssis
CHASSIS_H = 10
LARGEUR = REM_W + 2 * PAROI  # largeur du camion
# Cabine
CAB_L, CAB_H = 45, 60
ECART = 3                    # espace remorque / cabine
# Roues
ROUE_R, ROUE_EP = 11, 8
# LED
LED_D = 5.2                  # LED 5 mm (mettre 10.2 pour une LED 10 mm)
POCHE_L, POCHE_W, POCHE_H = 26, 22, 7   # logement support pile CR2032 (par dessous)
# --------------------------------------------

def box(x0, y0, z0, x1, y1, z1):
    return Manifold.cube([x1 - x0, y1 - y0, z1 - z0]).translate([x0, y0, z0])

def cyl_y(x, z, r, y0, y1, seg=64):
    return (Manifold.cylinder(y1 - y0, r, quality=seg)
            .rotate([-90, 0, 0]).translate([x, y0, z]))

def cyl_z(x, y, z0, z1, r, seg=48):
    return Manifold.cylinder(z1 - z0, r, quality=seg).translate([x, y, z0])

W2 = LARGEUR / 2
REM_EXT_L = REM_L + 2 * PAROI
CAB_X0 = REM_EXT_L + ECART
CAB_X1 = CAB_X0 + CAB_L
REM_CX = REM_EXT_L / 2       # centre de la remorque en x

# ================= BASE =================
base = box(0, -W2, 0, CAB_X1, W2, CHASSIS_H)

# Rebord d'emboîtement (le capot vient se poser par-dessus)
lip_o = (REM_L - 2 * JEU, REM_W - 2 * JEU)
lip_i = (lip_o[0] - 2 * PAROI, lip_o[1] - 2 * PAROI)
lip = (box(REM_CX - lip_o[0] / 2, -lip_o[1] / 2, CHASSIS_H,
           REM_CX + lip_o[0] / 2, lip_o[1] / 2, CHASSIS_H + 4)
       - box(REM_CX - lip_i[0] / 2, -lip_i[1] / 2, CHASSIS_H - 1,
             REM_CX + lip_i[0] / 2, lip_i[1] / 2, CHASSIS_H + 5))
base += lip

# Cabine
cab = box(CAB_X0, -W2, CHASSIS_H, CAB_X1, W2, CHASSIS_H + CAB_H)
# Toit arrondi à l'avant (chanfrein)
chanfrein = (Manifold.cube([12, LARGEUR + 2, 12]).rotate([0, 45, 0])
             .translate([CAB_X1, -W2 - 1, CHASSIS_H + CAB_H - 8.5]))
cab -= chanfrein
# Pare-brise (creux de 1 mm sur la face avant)
cab -= box(CAB_X1 - 1, -W2 + 4, CHASSIS_H + CAB_H * 0.55,
           CAB_X1 + 1, W2 - 4, CHASSIS_H + CAB_H * 0.85)
# Vitres latérales
for s in (-1, 1):
    y = s * W2
    cab -= box(CAB_X0 + 14, y - 1, CHASSIS_H + CAB_H * 0.55,
               CAB_X1 - 6, y + 1, CHASSIS_H + CAB_H * 0.85)
# Calandre
for i in range(5):
    z = CHASSIS_H + 6 + i * 4
    cab -= box(CAB_X1 - 1, -W2 + 8, z, CAB_X1 + 1, W2 - 8, z + 2)
# Phares (petits trous, peuvent accueillir des LED 3 mm)
for s in (-1, 1):
    cab -= (Manifold.cylinder(6, 1.6, quality=32)
            .rotate([0, 90, 0]).translate([CAB_X1 - 5, s * (W2 - 4.5), CHASSIS_H + 10]))
base += cab
# Pare-chocs
base += box(CAB_X1, -W2, 2, CAB_X1 + 3, W2, CHASSIS_H + 3)

# Roues (posées à plat sur le plateau, z >= 0)
roues_x = [18, REM_EXT_L - 18, CAB_X0 + 14]
for x in roues_x:
    for s in (-1, 1):
        y0, y1 = (W2 - ROUE_EP + 2, W2 + 2) if s > 0 else (-W2 - 2, -W2 + ROUE_EP - 2)
        r = cyl_y(x, ROUE_R, ROUE_R, y0, y1)
        moyeu = cyl_y(x, ROUE_R, ROUE_R * 0.45,
                      y1 - 1 if s > 0 else y0, y1 + 1 if s > 0 else y0 + 1)
        base += r - moyeu
base = base - box(-50, -100, -50, 400, 100, 0)  # coupe tout ce qui est sous z=0

# Emplacement LED : trou traversant + logement pile par dessous
base -= cyl_z(REM_CX, 0, -1, CHASSIS_H + 5, LED_D / 2)
base -= box(REM_CX - POCHE_L / 2, -POCHE_W / 2, -1,
            REM_CX + POCHE_L / 2, POCHE_W / 2, POCHE_H)
# Passage de câble vers l'arrière (pour un interrupteur ou une alim USB)
base -= box(-1, -3, -1, REM_CX - POCHE_L / 2 + 1, 3, 4)

# ================= CAPOT DE REMORQUE =================
ext = box(0, -W2, 0, REM_EXT_L, W2, REM_H + PAROI)
inte = box(PAROI, -REM_W / 2, -1, REM_EXT_L - PAROI, REM_W / 2, REM_H)
capot = ext - inte
# Fente sur le dessus pour glisser la carte parfumée
fente_l = CARTE_L + 1
capot -= box(REM_EXT_L / 2 - fente_l / 2, -(CARTE_EP + 0.8) / 2, REM_H - 1,
             REM_EXT_L / 2 + fente_l / 2, (CARTE_EP + 0.8) / 2, REM_H + PAROI + 1)
# Aérations sur les côtés (laissent passer parfum et lumière)
nx = int((REM_L - 10) // 14)
x_start = REM_EXT_L / 2 - (nx * 14 - 4) / 2
for i in range(nx):
    for j in range(4):
        x = x_start + i * 14
        z = 12 + j * (REM_H - 24) / 3
        capot -= box(x, -W2 - 1, z, x + 10, W2 + 1, z + 4)
# Aérations à l'arrière
for j in range(4):
    z = 12 + j * (REM_H - 24) / 3
    capot -= box(-1, -REM_W / 2 + 4, z, PAROI + 1, REM_W / 2 - 4, z + 4)
# Retourner pour imprimer le toit sur le plateau
capot = capot.rotate([180, 0, 0]).translate([0, 0, REM_H + PAROI])

# ================= EXPORT =================
def export(m, path):
    mesh = m.to_mesh()
    t = trimesh.Trimesh(np.asarray(mesh.vert_properties)[:, :3],
                        np.asarray(mesh.tri_verts), process=True)
    t.export(path)
    print(f"{path}: {t.extents.round(1)} mm, étanche={t.is_watertight}, "
          f"{len(t.faces)} triangles")
    return t

if __name__ == "__main__":
    import os
    d = os.path.dirname(os.path.abspath(__file__))
    export(base, os.path.join(d, "base.stl"))
    export(capot, os.path.join(d, "remorque.stl"))
    # Assemblage pour aperçu uniquement
    assemble = base + capot.rotate([180, 0, 0]).translate([0, 0, REM_H + PAROI + CHASSIS_H])
    export(assemble, os.path.join(d, "assemblage_apercu.stl"))
