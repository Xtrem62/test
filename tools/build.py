#!/usr/bin/env python3
"""Version à déployer dans Home Assistant (ressource inline limitée à 128 000 octets) :
la source sans ses lignes de commentaires « // … ». Usage : python3 tools/build.py [source] > sortie"""
import re, sys

def build(src: str) -> str:
    return "".join(l for l in src.splitlines(keepends=True) if not re.match(r"^\s*//", l))

if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else "avatar-assistant-card.js"
    sys.stdout.write(build(open(path, encoding="utf-8").read()))
