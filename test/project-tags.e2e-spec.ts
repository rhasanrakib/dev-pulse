import { NestExpressApplication } from '@nestjs/platform-express';
import { getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { createTestApp, loginAdmin, type Agent } from './support/test-app';
import { Project, type ProjectDocument } from '../src/modules/projects/schemas/project.schema';
import { ProjectTag, type ProjectTagDocument } from '../src/modules/projects/schemas/project-tag.schema';

/** Tagging Projects from their form, and the Projects page's list and tag views. */
const SLUG = 'e2e-tag-';
const TAG = 'E2E Payments';
const OTHER = 'E2E Internal';

describe('Project tags (e2e)', () => {
  let app: NestExpressApplication;
  let agent: Agent;
  let csrf: string;
  let projects: Model<ProjectDocument>;
  let tags: Model<ProjectTagDocument>;

  const cleanup = async () => {
    await projects.deleteMany({ slug: { $regex: `^${SLUG}` } });
    await tags.deleteMany({ key: { $in: [TAG.toLowerCase(), OTHER.toLowerCase()] } });
  };
  const create = (slug: string, tag: string) =>
    agent.post('/projects').type('form').send({ _csrf: csrf, name: `E2E Tag ${slug}`, slug: `${SLUG}${slug}`, tag });
  const projectOf = (slug: string) => projects.findOne({ slug: `${SLUG}${slug}` }).lean();

  beforeAll(async () => {
    app = await createTestApp();
    ({ agent, csrf } = await loginAdmin(app));
    projects = app.get(getModelToken(Project.name));
    tags = app.get(getModelToken(ProjectTag.name));
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('makes a tag from a new name, and reuses it whatever the case or spacing', async () => {
    expect((await create('pay', TAG)).status).toBe(302);
    expect((await create('refund', `  ${TAG.toLowerCase()}   `)).status).toBe(302);
    expect((await create('plain', '')).status).toBe(302);

    const made = await tags.find({ key: TAG.toLowerCase() }).lean();
    expect(made).toHaveLength(1);
    expect(made[0].name).toBe(TAG); // as first typed
    expect(String((await projectOf('pay'))!.tagId)).toBe(String(made[0]._id));
    expect(String((await projectOf('refund'))!.tagId)).toBe(String(made[0]._id));
    expect((await projectOf('plain'))!.tagId).toBeNull();

    // The form offers existing tags in its dropdown
    const form = (await agent.get('/projects/new')).text;
    expect(form).toContain('list="project-tags"');
    expect(form).toContain(`<option value="${TAG}">`);
  });

  it('changes, makes and clears a tag from the edit form', async () => {
    const pay = (await projectOf('pay'))!;
    const edit = (await agent.get(`/projects/${pay._id}/edit`)).text;
    expect(edit).toMatch(new RegExp(`id="tag" name="tag" value="${TAG}"`));

    await agent.post(`/projects/${pay._id}`).type('form').send({ _csrf: csrf, name: pay.name, tag: OTHER });
    const other = await tags.findOne({ key: OTHER.toLowerCase() }).lean();
    expect(String((await projectOf('pay'))!.tagId)).toBe(String(other!._id));

    await agent.post(`/projects/${pay._id}`).type('form').send({ _csrf: csrf, name: pay.name, tag: '' });
    expect((await projectOf('pay'))!.tagId).toBeNull();

    // Too long, or markup, is refused and nothing changes
    await agent.post(`/projects/${pay._id}`).type('form').send({ _csrf: csrf, name: pay.name, tag: 'x'.repeat(41) });
    await agent.post(`/projects/${pay._id}`).type('form').send({ _csrf: csrf, name: pay.name, tag: '<b>' });
    expect((await projectOf('pay'))!.tagId).toBeNull();
    await agent.post(`/projects/${pay._id}`).type('form').send({ _csrf: csrf, name: pay.name, tag: TAG });
  });

  it('shows a list view and a view grouped by tag, and remembers the choice', async () => {
    const q = encodeURIComponent('E2E Tag');
    const list = (await agent.get(`/projects?view=list&q=${q}`)).text;
    expect(list).toMatch(/id="view-list" aria-current="page"|aria-current="page" id="view-list"/);
    expect(list).not.toContain('data-tag-group');
    expect(list).toContain(`data-project-tag>${TAG}</span>`);

    const grouped = (await agent.get(`/projects?view=tags&q=${q}`)).text;
    expect(grouped).toContain(`data-tag-group="${TAG}"`);
    expect(grouped).toContain('data-tag-group=""'); // No tag
    const tagged = grouped.slice(grouped.indexOf(`data-tag-group="${TAG}"`), grouped.indexOf('data-tag-group=""'));
    expect(tagged).toContain(`${SLUG}pay`);
    expect(tagged).toContain(`${SLUG}refund`);
    expect(tagged).not.toContain(`${SLUG}plain`);
    expect(grouped.slice(grouped.indexOf('data-tag-group=""'))).toContain(`${SLUG}plain`);
    // A tag with no Projects (here E2E Internal) gets no group
    expect(grouped).not.toContain(`data-tag-group="${OTHER}"`);

    // Without ?view= the last choice is kept
    expect((await agent.get(`/projects?q=${q}`)).text).toContain(`data-tag-group="${TAG}"`);
    await agent.get('/projects?view=list');
    expect((await agent.get(`/projects?q=${q}`)).text).not.toContain('data-tag-group');
  });
});
