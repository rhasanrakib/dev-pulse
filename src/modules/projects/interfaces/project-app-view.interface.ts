import type { Types } from 'mongoose';
import type { ProjectApp } from '../schemas/project-app.schema';

/**
 * A Project's app with the Project fields deploy code needs. `_id` and
 * `projectId` are both the Project's id; `name` is the Project's name.
 */
export type ProjectAppView = ProjectApp & {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  name: string;
  projectSlug: string;
};
