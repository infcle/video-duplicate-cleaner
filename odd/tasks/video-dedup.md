# video-duplicate-cleaner

## Specs

S1. The tool scans a flat media directory and finds duplicate videos using two independent strategies: byte-identical copies (size pre-filter + SHA-256) and near-duplicates (same duration + resolution, parsed from the container header).

S2. Exact duplicates are reported only when their full SHA-256 matches. Zero-byte files are never treated as duplicates of each other; they are listed separately as empty downloads.

S3. Near-duplicates are reported only when the group shares a duration within 0.5s and a resolution, the size ratio between the largest and smallest member is below 1.35, and the parsed duration is at least 1 second.

S4. One file belongs to at most one group. A file that is the recommended keeper of one group can never be moved as a victim of another group.

S5. Organizing moves every copy of a group into a single review folder, so the original and its duplicates sit side by side. Moves are renames inside the same volume and never copy bytes.

S6. Each review folder carries a `LEEME.txt` stating the evidence and which copy is recommended.

S7. The web interface plays any copy of a group inline, with a Stop control that stops playback and releases the file.

S8. The web interface has a Delete button per file. Delete moves the file to a trash folder inside the review area; an Undo action restores it. Nothing is destroyed by a single click.

S9. The web interface has an Empty trash action that permanently removes the trashed files and reports the freed space. This is the only destructive operation and it asks for confirmation.

S10. When a group is reduced to a single remaining copy, that copy returns to the media root automatically and the group leaves the review list.

S11. The server binds to the loopback interface only and serves video files with HTTP range support so seeking works on large files.

S12. The server refuses any path that resolves outside the configured media root.

S13. The interface updates live after every action: remaining groups, remaining files, and bytes reclaimed.

S14. A group may hold two or more copies. Nothing in the analysis, the review layout, or the interface assumes a pair, and a group of N is presented as N.

S15. Duration is recorded for every file and used as its own criterion: it cross-checks exact groups (members whose hashes match must also agree on duration) and it builds duration clusters independently of resolution.

S16. For each file the tool reports every candidate possibility it found, graded by confidence, instead of only the single pairing it recommends: `identical` (same SHA-256), `likely` (duration within 0.5s and same resolution), `possible` (duration within 0.5s, resolution differs). Low-confidence clusters stay labeled as such and never become a deletion target on their own.

S17. A duration cluster is only expanded into pairwise possibilities when it is small enough to be reviewable; larger clusters are reported as a cluster summary so the interface never floods the user with noise.

S18. Deleting a file offers two distinct actions: send to trash (recoverable through Undo until the trash is emptied) and delete permanently (immediate, irreversible, always behind a confirmation naming the file and its size). The interface never performs a permanent delete without that confirmation.

S19. A permanent delete frees space immediately and is counted separately from the trash, so the interface can report bytes freed for good next to bytes waiting in the trash.

S20. Undo is offered only for a trash deletion. The interface never shows an undo affordance for an operation that cannot be undone.

S21. The project documents its architecture, its language and runtime, and how to run it, in the repository itself, and that documentation is kept current with the code.

S22. The interface has a menu bar with the active folder, a way to choose a different folder, and a way to start a scan, so the folder can be picked without restarting the server.

S23. The server can start without a folder. In that case the interface opens in picker mode and asks for one.

S24. The folders used before are remembered and offered as a shortcut.

S25. A scan started from the interface reports its progress until it finishes, and the groups appear without a reload.

S26. Browsing may list directories the operating system lets the user read, because that is what choosing a folder means. Every mutation stays confined to the active folder: a browse path is never a write target.

## Tasks

| ID | Spec | Route | Commit |
| --- | --- | --- | --- |
| T1 | S1, S12 | inline | scaffolding: package, config, inventory, path guard |
| T2 | S1, S2, S3 | inline | MP4 header probe, exact and near grouping |
| T3 | S4, S5, S6, S10 | inline | organize into review folders with LÉEME evidence |
| T4 | S7, S8, S9, S11, S13 | inline | HTTP server with range streaming, delete/undo/empty API |
| T5 | S7, S8, S9, S13 | inline | web interface: player, stop, delete, undo, live counters |
| T6 | all | inline | README, tests, publish to GitHub |
| T7 | S14, S15, S16, S17 | inline | N-way groups, duration criterion, graded candidate possibilities |
| T8 | S18-S20 | inline | permanent delete alongside trash, separate freed counter |
| T9 | S21 | inline | ARCHITECTURE.md plus run instructions in the README |
| T10 | S22-S26 | inline | folder menu, directory browser, in-place scan with progress |

## Log

L1 (user, verbatim): "ok esta super, qusiiera que a ese programa le demo el stop y tambien el boton de eliminar, y asi se empece a actuualizar y asi empezare a eliminar varios archivos, es un proyectito, verdad , quisera que pongamos ese proyecto en mi git y lo subamos a mi git personal"

L2 (user, verbatim): "con su respectivo readme"

L3 (user decisions): project path `G:\Centralizado\video-dedup`; repository name `video-duplicate-cleaner`; visibility public; the Stop control stops playback.

L4 (user, verbatim): "tambein ese programa debe analizar si existe mas de una posibilidad, ya que puede que hay ams de un video, tambien analiza el tiempo ya que pued e ser otra alternativa"

L5 (user, verbatim): "quisiera tener la opcion de elimar definitiamente o enviar a la papelera, y tambien en el codigo que estamos usando, la arquitectura , el lenguaje y como levantar el proyecto"

L6 (user, verbatim): "no se ve responsivo mas que todo las letras al achivcar la pantalla, correijamos eso" / "y que el reproductor este en mute"

L7 (user, verbatim): "quisiera tambien que este proyecto le agreges un menu, y donde corramos o selecionemos un path para asi indicar donde debe realizar las verificaciones"
