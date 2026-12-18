/** The result of the last change, shown once on the next page. */
export interface ResultNote {
  ok: boolean;
  title: string;
  output: string;
  restored?: boolean;
  reloaded?: boolean;
}
