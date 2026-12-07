import { Filter, RotateCcw } from 'lucide-react';
import type { Chapter4Question } from '@/types/spec';
import { CH4_COLLECTIONS } from '@/data/questionBank';
import {
  DEFAULT_PRACTICE_FILTERS,
  type PracticeFilterState,
  type PracticeSourceFilter,
  type PracticeStudyMode,
} from '@/lib/practiceFilters';
import { formatTopicLabel } from '@/lib/topicLabels';
import type { PracticeFilterStatus } from '@/lib/demoGrader';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/FormControls';
import { StatusIndicator } from '@/components/ui/FeedbackAndNav';

interface PracticeFiltersBarProps {
  filters: PracticeFilterState;
  onChangeFilters: (next: PracticeFilterState) => void;
  filteredCount: number;
  totalCount: number;
  availableTopics: string[];
  typeLabels: Record<Chapter4Question['type'], string>;
  expanded: boolean;
  onToggleExpanded: () => void;
}

const STUDY_MODES: { id: PracticeStudyMode; label: string }[] = [
  { id: 'by_exam', label: 'Theo đề gốc' },
  { id: 'by_topic', label: 'Theo chủ đề' },
  { id: 'unstarted', label: 'Câu chưa làm' },
  { id: 'mistakes', label: 'Câu từng làm sai' },
  { id: 'synthetic', label: 'Bài tập biến thể' },
  { id: 'all', label: 'Tất cả' },
];

export function PracticeFiltersBar({
  filters,
  onChangeFilters,
  filteredCount,
  totalCount,
  availableTopics,
  typeLabels,
  expanded,
  onToggleExpanded,
}: PracticeFiltersBarProps) {
  const handleSelectMode = (mode: PracticeStudyMode) => {
    if (mode === 'by_exam') {
      onChangeFilters({
        ...DEFAULT_PRACTICE_FILTERS,
        studyMode: 'by_exam',
        collectionId:
          filters.collectionId === 'all' || filters.collectionId === 'synthetic'
            ? 'exam-khang-gk2-p04'
            : filters.collectionId,
      });
      return;
    }
    if (mode === 'synthetic') {
      onChangeFilters({
        ...DEFAULT_PRACTICE_FILTERS,
        studyMode: 'synthetic',
        collectionId: 'synthetic',
        sourceOrigin: 'synthetic',
      });
      return;
    }
    onChangeFilters({
      ...DEFAULT_PRACTICE_FILTERS,
      studyMode: mode,
      collectionId: 'all',
    });
  };

  const hasExtraFilters =
    filters.topicId !== 'all' ||
    filters.questionType !== 'all' ||
    filters.difficulty !== 'all' ||
    filters.sourceOrigin !== 'all' ||
    filters.status !== 'all';

  return (
    <div className="practice-filter-bar" role="region" aria-label="Bộ lọc bài tập Chương 4">
      <div className="practice-filter-top">
        <div className="practice-mode-pills" role="group" aria-label="Chế độ chọn bài luyện tập">
          {STUDY_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`library-filter-pill ${filters.studyMode === m.id ? 'library-filter-pill--active' : ''}`.trim()}
              onClick={() => handleSelectMode(m.id)}
            >
              {m.id === 'all' ? `Tất cả (${totalCount})` : m.label}
            </button>
          ))}
        </div>

        <div className="practice-filter-controls">
          {filters.studyMode === 'by_exam' && (
            <select
              id="filter-exam"
              aria-label="Đề thi / Bộ bài tập (giữ thứ tự gốc)"
              className="ui-select"
              style={{ width: 'auto', minWidth: 185, maxWidth: 270 }}
              value={filters.collectionId}
              onChange={(e) =>
                onChangeFilters({
                  ...filters,
                  collectionId: e.target.value as PracticeFilterState['collectionId'],
                })
              }
            >
              {CH4_COLLECTIONS.filter((c) => c.id !== 'synthetic').map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          )}

          {filters.studyMode === 'by_topic' && (
            <select
              id="filter-topic"
              aria-label="Chủ đề"
              className="ui-select"
              style={{ width: 'auto', minWidth: 180, maxWidth: 260 }}
              value={filters.topicId}
              onChange={(e) => onChangeFilters({ ...filters, topicId: e.target.value })}
            >
              <option value="all">Tất cả chủ đề</option>
              {availableTopics.map((tid) => (
                <option key={tid} value={tid}>
                  {formatTopicLabel(tid)}
                </option>
              ))}
            </select>
          )}

          <div className="practice-filter-actions">
            <Button
              variant={expanded || hasExtraFilters ? 'primary' : 'secondary'}
              size="sm"
              onClick={onToggleExpanded}
              aria-expanded={expanded}
            >
              <Filter size={13} />
              <span>Bộ lọc chi tiết</span>
            </Button>
            {hasExtraFilters && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChangeFilters({
                    ...DEFAULT_PRACTICE_FILTERS,
                    studyMode: filters.studyMode,
                    collectionId: filters.collectionId,
                  })
                }
              >
                <RotateCcw size={13} />
                <span>Xóa lọc</span>
              </Button>
            )}
            <StatusIndicator
              tone={filteredCount === 0 ? 'warning' : 'info'}
              label={`${filteredCount}/${totalCount} câu`}
              dot={false}
            />
          </div>
        </div>
      </div>

      {expanded && (
        <div className="practice-filter-grid">
          {filters.studyMode !== 'by_topic' && (
            <Select
              id="filter-topic-detail"
              label="Chủ đề"
              value={filters.topicId}
              options={[
                { value: 'all', label: 'Tất cả chủ đề' },
                ...availableTopics.map((tid) => ({
                  value: tid,
                  label: formatTopicLabel(tid),
                })),
              ]}
              onChange={(e) => onChangeFilters({ ...filters, topicId: e.target.value })}
            />
          )}

          <Select
                id="filter-type"
                label="Dạng bài"
                value={filters.questionType}
                options={[
                  { value: 'all', label: 'Tất cả dạng bài' },
                  ...Object.entries(typeLabels).map(([val, label]) => ({
                    value: val,
                    label,
                  })),
                ]}
                onChange={(e) =>
                  onChangeFilters({
                    ...filters,
                    questionType: e.target.value as PracticeFilterState['questionType'],
                  })
                }
              />

              <Select
                id="filter-difficulty"
                label="Độ khó"
                value={filters.difficulty}
                options={[
                  { value: 'all', label: 'Mọi mức độ' },
                  { value: 'basic', label: 'Cơ bản (Basic)' },
                  { value: 'exam', label: 'Mức đề thi (Exam)' },
                  { value: 'advanced', label: 'Nâng cao (Advanced)' },
                ]}
                onChange={(e) =>
                  onChangeFilters({
                    ...filters,
                    difficulty: e.target.value as PracticeFilterState['difficulty'],
                  })
                }
              />

              <Select
                id="filter-source"
                label="Nguồn câu hỏi"
                value={filters.sourceOrigin}
                options={[
                  { value: 'all', label: 'Tất cả nguồn (có nhãn phân biệt)' },
                  { value: 'real_exam', label: 'Đề thi thật (Khang, Trinh, Phương, Kim Anh, K53–K56, Moodle)' },
                  { value: 'slide', label: 'Bài tập Slide Chương 4' },
                  { value: 'synthetic', label: 'Biến thể tự biên soạn' },
                ]}
                onChange={(e) =>
                  onChangeFilters({
                    ...filters,
                    sourceOrigin: e.target.value as PracticeSourceFilter,
                  })
                }
              />

              <Select
                id="filter-status"
                label="Trạng thái luyện tập"
                value={filters.status}
                options={[
                  { value: 'all', label: 'Tất cả trạng thái' },
                  { value: 'unstarted', label: 'Chưa làm' },
                  { value: 'in_progress', label: 'Đang làm' },
                  { value: 'correct', label: 'Đúng' },
                  { value: 'incorrect', label: 'Sai' },
                  { value: 'partial', label: 'Đúng một phần' },
                  { value: 'manual_review', label: 'Cần tự đối chiếu' },
                ]}
                onChange={(e) =>
                  onChangeFilters({
                    ...filters,
                    status: e.target.value as PracticeFilterStatus | 'all',
                  })
                }
              />
        </div>
      )}
    </div>
  );
}
