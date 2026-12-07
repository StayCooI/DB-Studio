import { Compass, X } from 'lucide-react';
import type { RoadmapPracticeScope } from '@/lib/roadmapScope';
import { formatTopicLabel } from '@/lib/topicLabels';
import { Button } from './Button';

interface RoadmapScopeBannerProps {
  scope: RoadmapPracticeScope;
  filteredCount: number;
  onClear: () => void;
}

export function RoadmapScopeBanner({
  scope,
  filteredCount,
  onClear,
}: RoadmapScopeBannerProps) {
  return (
    <div
      className="roadmap-scope-banner"
      role="status"
      aria-label={`Đang lọc theo ${scope.title}`}
    >
      <div className="roadmap-scope-banner__info">
        <span className="roadmap-scope-banner__icon" aria-hidden="true">
          <Compass size={15} />
        </span>
        <div className="roadmap-scope-banner__text">
          <div className="roadmap-scope-banner__title">
            <strong>{scope.title}</strong>
            <span className="roadmap-scope-banner__count font-mono">
              {filteredCount} câu trong lộ trình
            </span>
          </div>
          {scope.topicIds.length > 0 && (
            <div className="roadmap-scope-banner__topics">
              {scope.topicIds.slice(0, 4).map((tid) => (
                <span key={tid} className="roadmap-scope-chip">
                  {formatTopicLabel(tid)}
                </span>
              ))}
              {scope.topicIds.length > 4 && (
                <span className="roadmap-scope-chip">+{scope.topicIds.length - 4} chủ đề</span>
              )}
            </div>
          )}
        </div>
      </div>

      <Button variant="ghost" size="sm" onClick={onClear}>
        <X size={14} />
        <span>Xóa bộ lọc lộ trình</span>
      </Button>
    </div>
  );
}
