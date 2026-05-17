# Texture assets

Drop the New Mexico Scorpions hockey-puck graphic in this folder as:

```
public/textures/hockey-puck.webp
```

(or `.png` — the loader tries both). The `VCRPuckDial` component will
automatically use it. If neither file is present a procedural fallback
draws a black puck with stylized scorpion-color accents.
