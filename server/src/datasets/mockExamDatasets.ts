import { CK20211_02_NO_DL0010 } from './ck20211.ts';
import { DATASETS_BY_ID, type SqlDatasetDefinition } from './fixtureQlbd.ts';
import { QLCB_EDGE } from './sampleExams.ts';

// These question-specific seeds already exist for grading. Expose them only through Mock Exam.
export const MOCK_EXAM_DATASETS_BY_ID: Record<string, SqlDatasetDefinition> = {
  ...DATASETS_BY_ID,
  [CK20211_02_NO_DL0010.id]: CK20211_02_NO_DL0010,
  'qlchuyenbay-edge': { ...QLCB_EDGE, id: 'qlchuyenbay-edge' },
};
