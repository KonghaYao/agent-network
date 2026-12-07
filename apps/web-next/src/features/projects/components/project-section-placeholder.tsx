import type { LucideIcon } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface ProjectSectionPlaceholderProps {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
  readonly notes: readonly string[];
}

export function ProjectSectionPlaceholder({
  icon: Icon,
  title,
  description,
  notes,
}: ProjectSectionPlaceholderProps) {
  return (
    <Card className="border-dashed shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Icon className="size-4" aria-hidden="true" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-8">
          <ul className="mx-auto flex max-w-lg flex-col gap-2 text-xs leading-relaxed text-muted-foreground">
            {notes.map((note) => (
              <li key={note} className="flex gap-2">
                <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}
