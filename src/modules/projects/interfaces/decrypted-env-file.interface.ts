/** An env file with its content, held in memory during a deployment only. */
export interface DecryptedEnvFile {
  name: string;
  content: string;
  runtime: boolean;
  buildPath: string | null;
}
