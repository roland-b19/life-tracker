# Anatomy model attribution

BodyParts3D, © The Database Center for Life Science licensed under CC Attribution-Share Alike 2.1 Japan.

- Original dataset: [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html), release 3.0 (20110915), polygon reduction 95%.
- Copy used: binary STL conversions of that release in [Kevin-Mattheus-Moerman/BodyParts3D](https://github.com/Kevin-Mattheus-Moerman/BodyParts3D) (`assets/BodyParts3D_data/stl/`, commit `f0eeb6e`), which distributes the data under CC BY-SA 2.1 Japan.
- Retrieved: 2026-10-16. Every input file is pinned by SHA-256 in the upstream [organui/muscles-3d](https://github.com/organui/muscles-3d) repository.
- Model/data license: [CC BY-SA 2.1 Japan](https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en). `muscles-v2.glb` is an adaptation and is shared under the same license.
- Original work: Mitsuhashi et al., “BodyParts3D: 3D structure database for anatomical concepts”, Nucleic Acids Research 37 (2009), D782–D785. [DOI](https://doi.org/10.1093/nar/gkn613).

Changes by OrganUI: selected 428 muscle and tendon meshes and combined them into 177 structures, welded duplicate STL vertices, simplified geometry to within 0.8 mm of the source with meshoptimizer, recentered and uniformly scaled coordinates, changed axes from Z-up to Y-up, recomputed smooth normals, assigned illustrative colors, and converted STL to GLB. No sculpting or invented anatomy.

Changes by Life Tracker (2026-11-29): simplified to 49,282 triangles and quantized with glTF-Transform (`KHR_mesh_quantization`, read by three's `GLTFLoader` with no decoder); the 177 mesh names are unchanged. From the OrganUI file (`muscles.glb`, 301,724 triangles), with these commands:

```
npx @gltf-transform/cli@4.5.1 weld muscles.glb w.glb
npx @gltf-transform/cli@4.5.1 simplify w.glb s.glb --ratio 0.15 --error 0.01
npx @gltf-transform/cli@4.5.1 quantize s.glb muscles-v2.glb
```

A later change to the model takes a new file name (`/models/*` is served `immutable`) and a `CACHE` bump in `public/sw.js`.

The MIT license for original application code does not relicense this model or its derived screenshots. Preserve this attribution, the license link and the modification notice when redistributing the model or images of it. DBCLS does not endorse this demonstration. The source can contain missing or incorrect anatomical representations.
