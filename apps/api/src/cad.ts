// CAD projects (preview type "cad"): the preview is always something to look at.
// Code, diffs and pull request links are never offered as the preview.

// Added to the brief of every non-planning task on a CAD project.
export function cadRules(): string {
  return [
    '',
    '---',
    'This is a CAD project. The owner will not read code: the preview is pictures and a 3D model.',
    'Whatever the task changes (new or changed CadQuery scripts in cad/, or anything else that produces geometry),',
    'run the scripts and commit these files, using the repo\'s own export/render tooling where it has some:',
    '- PNG renders of every changed or new part IN ITS ASSEMBLY CONTEXT, four views each: iso, front, top and side',
    '  (e.g. `cad/renders/<part>-iso.png`, `-front.png`, `-top.png`, `-side.png`).',
    '- A GLB of the assembly (e.g. `cad/renders/assembly.glb`). OpenPocket shows it in its 3D viewer; no viewer page is needed.',
    'A check-only task that changes no geometry (for example a script that prints whether parts mirror) still has to:',
    '- state the result in plain words, in the final answer and the pull request description, and',
    '- commit a render of the parts it checked.',
    'If you cannot produce the renders (missing tool, script error), commit nothing fake and say so in plain words,',
    'with the reason, in the final answer. Never point the owner at code or a diff as the thing to look at.',
  ].join('\n');
}
