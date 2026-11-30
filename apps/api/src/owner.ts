// "Chris's" / "James'" / "the owner's": the OWNER_NAME setting as a possessive.
export function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}
