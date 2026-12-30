import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CopilotChat, CopilotKitProvider } from '@copilotkit/react-core/v2';
import '@copilotkit/react-core/v2/styles.css';
import './styles.css';
import { useOnPage } from './useOnPage.js';

const PROJECTS = [
  { name: 'Lindqvist Bakery', work: 'Brand and packaging', lead: 'Noor Haddad', fee: '$18,400', due: 'February 12, 2027' },
  { name: 'Tidewater Museum', work: 'Exhibition signs', lead: 'Sam Ortiz', fee: '$32,000', due: 'March 30, 2027' },
  { name: 'Fennel & Co', work: 'Website refresh', lead: 'Noor Haddad', fee: '$9,750', due: 'January 22, 2027' },
];
const INVOICES = [
  { no: 'Invoice 214', to: 'Tidewater Museum', amount: '$16,000', state: 'Paid on December 4, 2026' },
  { no: 'Invoice 219', to: 'Lindqvist Bakery', amount: '$9,200', state: 'Due January 8, 2027' },
  { no: 'Invoice 221', to: 'Fennel & Co', amount: '$4,875', state: 'Overdue since December 18, 2026' },
];
const PAGES = [{ id: 'projects', name: 'Projects', about: 'Client work, who leads it, fees and due dates.' }, { id: 'invoices', name: 'Invoices', about: 'What was billed, paid and is owed.' }];
const HEADS = { projects: ['Client', 'Work', 'Lead', 'Fee', 'Due'], invoices: ['Invoice', 'Client', 'Amount', 'State'] };
const rows = () => ({ projects: PROJECTS.map((p) => [p.name, p.work, p.lead, p.fee, p.due]), invoices: INVOICES.map((i) => [i.no, i.to, i.amount, i.state]) });
const idOf = (page, i) => `${page[0].toUpperCase()}${i + 1}`;
const here = () => (location.hash === '#invoices' ? 'invoices' : 'projects');

const Grid = ({ page }) => (
  <table className="card">
    <thead><tr>{HEADS[page].map((h) => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows()[page].map((cells, i) => <tr key={cells[0]} data-openidiom-passage={idOf(page, i)}>{cells.map((c, n) => <td key={n}>{c}</td>)}</tr>)}</tbody>
  </table>
);

function Harbor() {
  const [page, setPage] = useState(here);
  const [day, setDay] = useState(PROJECTS[2].due);
  const [, redraw] = useState(0);
  useEffect(() => {
    const move = () => setPage(here());
    addEventListener('hashchange', move);
    return () => removeEventListener('hashchange', move);
  }, []);

  useOnPage({
    app: 'Harbor',
    pages: PAGES,
    current: here,
    go: (id) => { location.hash = id; },
    read: (id) => rows()[id].map((cells, i) => ({ id: idOf(id, i), text: cells.join(' | '), heading: HEADS[id].join(' | ') })),
    controls: [
      { id: 'fennel-due', page: 'projects', kind: 'field', label: 'Fennel & Co due date', risk: 'runs', el: '#due' },
      { id: 'fennel-save', page: 'projects', kind: 'button', label: 'Save due date', risk: 'asks', el: '#save' },
    ],
    customViews: true,
    tools: { search_payments: { source: 'Ledger', title: 'Payments' } },
  });

  return (
    <div className="app">
      <nav aria-label="Main">
        <b>Harbor</b>
        {PAGES.map((p) => <a key={p.id} href={`#${p.id}`} aria-current={page === p.id ? 'page' : undefined}>{p.name}</a>)}
      </nav>
      <main>
        {page === 'projects' ? (
          <>
            <h1>Projects</h1>
            <Grid page="projects" />
            <h2>Fennel & Co</h2>
            <div className="card form">
              <label>Due date <input id="due" value={day} onChange={(e) => setDay(e.target.value)} /></label>
              <button id="save" onClick={() => { PROJECTS[2].due = day; redraw((n) => n + 1); }}>Save due date</button>
            </div>
          </>
        ) : (
          <>
            <h1>Invoices</h1>
            <Grid page="invoices" />
          </>
        )}
      </main>
      <aside aria-label="Assistant"><CopilotChat /></aside>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}><Harbor /></CopilotKitProvider>);
