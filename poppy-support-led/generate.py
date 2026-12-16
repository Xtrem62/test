"""Support lumineux LED pour désodorisant camion "Poppy" (flacon Grace Mate 150 ml).

Pièces :
  - support.stl : socle avec assise conique (s'adapte à plusieurs diamètres de
                  fond de flacon), fenêtre centrale pour la lumière et logement
                  LED par dessous (prévu pour un module LED rond de 5 cm ou une
                  LED USB), sortie de câble latérale.
  - couvercle.stl : fond qui s'emboîte sous le socle et ferme le logement LED
                  (c'est là qu'on colle l'adhésif double face).

Cotes en mm, réglables ci-dessous.
Usage : python3 generate.py   (pip install manifold3d numpy trimesh)
"""
from manifold3d import Manifold, CrossSection
import numpy as np
import trimesh, os

# ---------------- Paramètres ----------------
D_EXT = 92            # diamètre extérieur du socle (flacon ≈ 95 mm de large)
H_LOGEMENT = 8        # hauteur du logement LED
D_LOGEMENT = 52       # diamètre du logement LED (module LED Ø50 mm + jeu)
EP_PLANCHER = 2       # épaisseur entre logement LED et assise
D_FENETRE = 36        # trou central par où passe la lumière
D_ASSISE_BAS = 40     # diamètre au fond de l'assise conique
D_ASSISE_HAUT = 84    # diamètre en haut de l'assise conique
H_ASSISE = 18         # profondeur de l'assise
CABLE_L, CABLE_H = 7, 4.5   # sortie de câble (USB fin)
EP_COUV = 2           # épaisseur du couvercle
JEU = 0.25            # jeu d'emboîtement
SEG = 160
# --------------------------------------------

def cyl(z0, h, d, d2=None):
    return Manifold.cylinder(h, d / 2, (d2 if d2 else d) / 2, SEG).translate([0, 0, z0])

H_TOT = H_LOGEMENT + EP_PLANCHER + H_ASSISE
Z_ASSISE = H_LOGEMENT + EP_PLANCHER

# --------- Socle ---------
# Corps avec un léger chanfrein en haut
support = cyl(0, H_TOT - 2, D_EXT) + cyl(H_TOT - 2, 2, D_EXT, D_EXT - 4)
# Assise conique pour le flacon
support -= cyl(Z_ASSISE, H_ASSISE + 0.01, D_ASSISE_BAS, D_ASSISE_HAUT + 0.02)
support -= cyl(Z_ASSISE + H_ASSISE - 0.01, 5, D_ASSISE_HAUT)
# Fenêtre lumineuse
support -= cyl(-1, H_TOT, D_FENETRE)
# Logement LED (ouvert par dessous)
support -= cyl(-1, H_LOGEMENT + 1, D_LOGEMENT)
# Sortie de câble
support -= Manifold.cube([D_EXT, CABLE_L, CABLE_H + 1]).translate([0, -CABLE_L / 2, -1])
# Rainures décoratives sur le pourtour (laissent aussi filtrer la lumière si imprimé en translucide)
for i in range(24):
    rainure = (Manifold.cube([3, 1.6, H_TOT - 8], center=True)
               .translate([D_EXT / 2, 0, H_LOGEMENT + (H_TOT - 8) / 2 + 2])
               .rotate([0, 0, i * 15 + 7.5]))
    support -= rainure

# --------- Couvercle ---------
couv = cyl(0, EP_COUV, D_EXT)
anneau = cyl(EP_COUV, 3, D_LOGEMENT - 2 * JEU) - cyl(EP_COUV - 1, 5, D_LOGEMENT - 2 * JEU - 3.2)
# encoche dans l'anneau pour le passage du câble
anneau -= Manifold.cube([D_EXT, CABLE_L + 6, 10]).translate([0, -(CABLE_L + 6) / 2, 0])
couv += anneau
# Petit trou central pour faire levier / démonter
couv -= cyl(-1, EP_COUV + 2, 6)

def export(m, path):
    mesh = m.to_mesh()
    t = trimesh.Trimesh(np.asarray(mesh.vert_properties)[:, :3],
                        np.asarray(mesh.tri_verts), process=True)
    t.export(path)
    print(f"{os.path.basename(path)}: {t.extents.round(1)} mm, étanche={t.is_watertight}")

if __name__ == "__main__":
    d = os.path.dirname(os.path.abspath(__file__))
    export(support, os.path.join(d, "support.stl"))
    export(couv, os.path.join(d, "couvercle.stl"))
    # Tableau : diamètre de fond de flacon -> hauteur à laquelle il se pose
    for fond in (45, 55, 65, 75):
        z = Z_ASSISE + (fond - D_ASSISE_BAS) / (D_ASSISE_HAUT - D_ASSISE_BAS) * H_ASSISE
        print(f"  fond Ø{fond} mm -> posé à {z:.1f} mm du bas")
