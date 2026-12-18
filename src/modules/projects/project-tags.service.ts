import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import { ProjectTag, ProjectTagDocument } from './schemas/project-tag.schema';

const MAX_TAG_LENGTH = 40;

/** Project tags: picked from the list, or made by typing a new name. */
@Injectable()
export class ProjectTagsService {
  constructor(@InjectModel(ProjectTag.name) private readonly model: Model<ProjectTagDocument>) {}

  findAll() {
    return this.model.find().sort({ key: 1 }).lean().exec();
  }

  /**
   * The id of the tag with this name, made if it is new. Blank means no tag.
   * Names match without regard to case or repeated spaces.
   */
  async resolve(raw: unknown): Promise<Types.ObjectId | null> {
    const name = (typeof raw === 'string' ? raw : '').trim().replace(/\s+/g, ' ');
    if (!name) return null;
    if (name.length > MAX_TAG_LENGTH) throw new BadRequestException(`Tag: at most ${MAX_TAG_LENGTH} characters`);
    if (/[<>]/.test(name)) throw new BadRequestException('Tag: letters, numbers, spaces and simple punctuation');
    const key = name.toLowerCase();
    // Upsert, so two people adding the same new tag at once get one tag
    const tag = await this.model
      .findOneAndUpdate({ key }, { $setOnInsert: { name, key } }, { upsert: true, new: true, setDefaultsOnInsert: true })
      .lean()
      .exec();
    return tag!._id as Types.ObjectId;
  }
}
