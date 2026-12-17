import type { Types } from 'mongoose';
import type { Service } from '../schemas/service.schema';

/** A Service as read with `.lean()`. */
export type ServiceType = Service & { _id: Types.ObjectId };
