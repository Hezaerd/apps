import { Checkbox } from '@base-ui/react/checkbox';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { tasks } from '../data/db.ts';
import type { PrioritySlot, Task } from '../data/db.ts';
import { today } from '../lib/dates.ts';
import type { IsoDate } from '../lib/dates.ts';

const SLOTS: readonly PrioritySlot[] = [1, 2, 3];

function addTask(date: IsoDate, title: string, priority: PrioritySlot | null) {
  tasks.insert({
    id: crypto.randomUUID(),
    date,
    title,
    done: false,
    priority,
    createdAt: Date.now(),
  });
}

/** Moving is always the user's choice: an unfinished task never changes day by itself. */
function moveToToday(task: Task) {
  tasks.update(task.id, (draft) => {
    draft.date = today();
    // Today may already have its three priorities, so it arrives as a plain to-do.
    draft.priority = null;
  });
}

function TaskRow({ task }: { task: Task }) {
  const late = !task.done && task.date < today();
  return (
    <div className="task">
      <label className="task-main">
        <Checkbox.Root
          className="task-box"
          checked={task.done}
          onCheckedChange={(checked) => {
            tasks.update(task.id, (draft) => {
              draft.done = checked;
            });
          }}
        >
          <Checkbox.Indicator className="task-tick">✓</Checkbox.Indicator>
        </Checkbox.Root>
        <span className={task.done ? 'task-text is-done' : 'task-text'}>{task.title}</span>
      </label>
      {late && (
        <button
          type="button"
          className="task-move"
          aria-label={`Reporter « ${task.title} » à aujourd'hui`}
          onClick={() => moveToToday(task)}
        >
          → Aujourd'hui
        </button>
      )}
      <button
        type="button"
        className="task-remove"
        aria-label={`Retirer « ${task.title} »`}
        onClick={() => tasks.delete(task.id)}
      >
        ×
      </button>
    </div>
  );
}

function TaskInput({
  placeholder,
  label,
  onAdd,
}: {
  placeholder: string;
  label: string;
  onAdd: (title: string) => void;
}) {
  const [draft, setDraft] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    const title = draft.trim();
    if (!title) return;
    onAdd(title);
    setDraft('');
  }

  return (
    <form className="task-add" onSubmit={submit}>
      <input
        className="task-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        enterKeyHint="done"
        autoCapitalize="sentences"
      />
    </form>
  );
}

export function Priorities({ date, tasks: dayTasks }: { date: IsoDate; tasks: readonly Task[] }) {
  return (
    <section className="card card-tint" aria-labelledby="priorities-title">
      <h2 id="priorities-title" className="card-title">
        Mes 3 priorités
      </h2>
      <ol className="priority-list">
        {SLOTS.map((slot) => {
          const task = dayTasks.find((candidate) => candidate.priority === slot);
          return (
            <li key={slot} className="priority">
              {task ? (
                <TaskRow task={task} />
              ) : (
                <TaskInput
                  placeholder={`Priorité ${slot}`}
                  label={`Priorité ${slot}`}
                  onAdd={(title) => addTask(date, title, slot)}
                />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function TodoList({ date, tasks: dayTasks }: { date: IsoDate; tasks: readonly Task[] }) {
  const todos = dayTasks.filter((task) => !task.priority);

  return (
    <section className="card card-todo" aria-labelledby="todo-title">
      <h2 id="todo-title" className="card-title">
        À faire
      </h2>
      <ul className="todo-list">
        {todos.map((task) => (
          <li key={task.id}>
            <TaskRow task={task} />
          </li>
        ))}
      </ul>
      <TaskInput
        placeholder="Ajouter…"
        label="Nouvelle tâche"
        onAdd={(title) => addTask(date, title, null)}
      />
    </section>
  );
}
