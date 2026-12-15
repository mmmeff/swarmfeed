import { BookOpen, Pencil, Search } from "lucide-react";
import { useState } from "react";
import type { Resource } from "../../shared/settings.ts";
import { Button } from "@/components/ui/button.tsx";

type Skill = Extract<Resource, { kind: "skill" }>;

export interface SkillsLibraryProps {
  skills: Skill[];
  onEdit: (skill: Skill) => void;
}

export function SkillsLibrary({ skills, onEdit }: SkillsLibraryProps) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();

  const matches = term
    ? skills.filter((skill) =>
        [skill.name, skill.description, skill.instructions].some((value) =>
          value?.toLowerCase().includes(term),
        ),
      )
    : skills;

  if (!skills.length)
    return (
      <p className="empty">
        Create a skill to give your bots reusable instructions.
      </p>
    );

  return (
    <section className="skill-library" aria-label="Library skills">
      <div className="row library-toolbar">
        <label className="skill-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            placeholder="Search skills"
            aria-label="Search skills"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <output className="mono">
          {term ? `${matches.length} of ` : ""}
          {skills.length} {skills.length === 1 ? "skill" : "skills"}
        </output>
      </div>
      {matches.map((skill) => (
        <article className="library-entry" key={skill.name}>
          <BookOpen size={16} aria-hidden="true" />
          <div>
            <h2>{skill.name}</h2>
            {skill.description && <p className="muted">{skill.description}</p>}
            {skill.description || skill.instructions.length > 320 ? (
              <details>
                <summary>Instructions</summary>
                <p>{skill.instructions}</p>
              </details>
            ) : (
              <p>{skill.instructions}</p>
            )}
          </div>
          <Button
            variant="outline"
            aria-label={`Edit ${skill.name}`}
            onClick={() => onEdit(skill)}
          >
            <Pencil />
            Edit
          </Button>
        </article>
      ))}
      {!matches.length && (
        <p className="empty">No skills match “{query.trim()}”.</p>
      )}
    </section>
  );
}
