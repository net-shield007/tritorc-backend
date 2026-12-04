// Database reads and deletes for the questionnaire admin screens. Kept apart from the controller so the
// HTTP layer can be tested without a database.
const TABLE = 'questionnaire_submissions';
const FILES = 'questionnaire_attachments';

function createQuestionnaireStore(db) {
  const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

  return {
    // One page of submissions, newest first, with how many files each has.
    async list({ questionnaire, q, limit, offset }) {
      const filter = (query) => {
        if (questionnaire) query.where('questionnaire', questionnaire);
        if (q) {
          const like = `%${escapeLike(q)}%`;
          query.where((w) => w.whereILike('company', like).orWhereILike('contact_name', like).orWhereILike('email', like));
        }
        return query;
      };
      const [{ count }] = await filter(db(TABLE)).count('id as count');
      const items = await filter(db(TABLE))
        .select(
          'id', 'questionnaire', 'company', 'contact_name', 'email', 'phone', 'created_at',
          db(FILES).count('*').whereRaw(`${FILES}.submission_id = ${TABLE}.id`).as('attachment_count'),
        )
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .limit(limit)
        .offset(offset);
      return { total: Number(count), items: items.map((r) => ({ ...r, attachment_count: Number(r.attachment_count) })) };
    },

    async get(id) {
      const row = await db(TABLE).where({ id }).first();
      if (!row) return null;
      const attachments = await db(FILES)
        .select('id', 'file_name', 'content_type', 'size_bytes')
        .where({ submission_id: id })
        .orderBy('id');
      return { ...row, attachments };
    },

    async getAttachment(submissionId, fileId) {
      return (await db(FILES).where({ id: fileId, submission_id: submissionId }).first()) || null;
    },

    async remove(id) {
      return db(TABLE).where({ id }).del(); // attachments go with it (ON DELETE CASCADE)
    },
  };
}

module.exports = { createQuestionnaireStore };
