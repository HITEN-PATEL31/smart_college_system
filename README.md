# College Management Portal

White-label, admin-customizable academic ERP: **React + Vite + Tailwind + TanStack Query/Table + Recharts** frontend,
**Express + PostgreSQL** backend. Four role portals (Admin, Professor, Student, Accountant) on one codebase.

* Admin rebrands the whole portal (name, logo, favicon, colours, login page, announcement, module on/off) **without code** — Admin → *Portal Customizer*.
* Onboarding with auto enrollment numbers, **one-time temporary passwords**, forced first-login password change and an admin **verification** step.
* Bulk `.xlsx` import (students, professors, marks) with downloadable templates and all-or-nothing validation.

> **Path warning:** run the project from a folder whose full path has no `*`, `?` or other glob characters
> (e.g. not `sem *8/…`). Vite/esbuild treat them as globs. The scripts already use Vite's native config loader
> to work around the config step, but keeping a clean path avoids surprises.

---

## 1. Quick start

Requirements: Node ≥ 20, PostgreSQL ≥ 13 (with the standard `pg_trgm` contrib extension).

```bash
cp .env.example .env            # then edit DATABASE_URL and the two JWT secrets
createdb college_portal
npm install                     # installs backend + frontend workspaces
npm run db:demo                 # schema + realistic demo data   (or: npm run db:init for an empty schema)
npm run dev                     # API on :4000, web on http://localhost:5173
```

Production (single origin, API serves the built SPA):

```bash
npm run build && NODE_ENV=production npm start      # http://localhost:4000
```

Useful commands

| Command | What it does |
|---|---|
| `npm run dev` | backend (`node --watch`) + Vite together |
| `npm run db:reset` | **drops everything** and reloads schema + demo data |
| `npm run db:build-demo` | regenerates `database/college_portal.sql` from `scripts/demo_seed.sql` |
| `npm test` | unit + API security tests (needs `TEST_DATABASE_URL`, see §6) |
| `npm run audit` | `npm audit --omit=dev` |

### Demo credentials (demo data only — password for all: `Demo@12345`)

| Role | Login ID |
|---|---|
| Admin | `admin` |
| Accountant | `acc01` |
| Lab assistant | `LAB1001` … `LAB1006` (My Salary only) |
| Professor | `EMP1001` … `EMP1009` (`EMP1001` can manage CSE timetables; `EMP1002` teaches only 09:00–13:00; `EMP1004` is off on Fridays) |
| Student | `24CSE0001` (also `24ECE…`, `24ME…`, sem-5 batch `23…`) |

Change or delete these before any real deployment (`database/college_portal_no_demo.sql` has no users at all —
create the first admin with the SQL snippet in §7).

---

## 2. Feature map

| Portal | Pages |
|---|---|
| **Auth** | Split-screen branded login · forced password reset for temp passwords |
| **Admin** | Faculty payroll · Timetable manager & setup · Analytics (Recharts) · User Onboarding · Bulk Excel Import · Master Data (departments, subjects, exams, halls, result publishing) · Cabin Manager · Interactive Seating Builder (auto-allocate + click-to-swap + invigilation) · **Portal Customizer** |
| **Professor** | My timetable + availability + suggestions (+ Manage timetable if permitted) · Fast bulk attendance (keyboard P/A/L) · Marks entry (manual + Excel) · Cabin hours · Exam duty with hall map |
| **Student** | Timetable · Digital ID · Attendance calculator (“you can skip N classes”) · Marksheet/GPA (published results only) · Seat & cabin finder · Fee portal |
| **Accountant** | Faculty salaries & payroll · Semester fee automation · Counter collection + receipt · Fee structures + one-click billing · Defaulters (CSV) · Receipt verification & authenticity lookup |

Global: collapsible sidebar, **Ctrl/⌘ + K** command palette (pages + role-scoped people/subject search), dark mode, live theme preview.

### Timetable module

* **Admin → Timetable Setup:** create *divisions* per class (auto-split students into A/B/…), define the day layout (periods, start time, period length, breaks, working days), classrooms, and **grant timetable permission to selected professors** (all departments, or one).
* **Admin / permitted professor → Timetable manager:** *Generate preview* → *Apply*, per class (department + semester). Every division gets its **own** timetable and a subject's teacher is never double-booked across divisions or classes. Click a lecture to move, lock or remove it; click an empty cell to add one. Locked lectures survive re-generation.
* **Professor → My Timetable:** own weekly grid, **My availability** (a window per weekday, e.g. Mon 09:00–15:00, Tue 09:00–13:00, or a day off — live impact preview before saving) and **Suggestions**.
* **Student → Timetable:** their division's grid with a “next class” card.
* Subjects have a *lectures per week* value (Master Data → Subjects) that drives the generator.
* **Smart assistant** = a transparent rule-based optimiser (no external AI service, no data leaves your server): it flags availability violations (with a one-click fix), unscheduled lectures, student gaps, split repeats, overloaded days, 4+ back-to-back lectures and heavy subjects in the last period, and ranks alternative slots for any lecture. An LLM could be added behind the same `/api/timetable/suggestions` endpoint later.
* Safety: DB unique constraints make double-booking a professor / division / room impossible even under concurrent edits; generation and edits take an advisory lock; changing a subject's professor clears its slots; a professor shrinking their window never moves lectures silently — the manager sees them as high-severity suggestions.

Existing database from the first version? Run `npm run db:migrate` (adds the timetable tables; safe to re-run), then create divisions in *Timetable Setup*.

### Fees: online payment and automatic semester billing

**Paying online (student → Fee Portal → Pay):** the server creates a gateway order, the student pays in the gateway's window (UPI / cards / net banking),
and the invoice is credited **only after the gateway's signature is verified on the server** — either from the checkout callback or the gateway webhook
(so a closed browser tab never loses a payment). There is no endpoint that lets a client declare an invoice paid. Partial payments are supported, a
receipt number is issued instantly and online payments are recorded as verified. If an invoice was settled at the counter while the student was
paying, the online payment is not applied; it appears under *Receipt Verification → needs refund*.

Going live with **Razorpay** (INR): set `PAYMENT_PROVIDER=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` in `.env`, and in the
Razorpay dashboard add the webhook `https://YOUR-DOMAIN/api/payments/webhook/razorpay` for `payment.captured`, `order.paid`, `payment.failed`.
Start with `rzp_test_…` keys. Signature checking is covered by automated tests, but **the live Razorpay API call has not been exercised in this repo**
(no keys here) — do one test-mode payment end to end before launch. The default `mock` provider is a built-in test gateway that is refused in production.

**Fee generation when a semester starts (Accountant / Admin → Semester & Fees):**
1. *Fee templates* — define each fee once (name, department or all, semester or all, amount, **due N days after the semester start**).
2. *Semester starts* — schedule e.g. “Odd Semester 2027” with a start date. On that date (checked at boot and hourly, safe with many workers) — or when you press
   **Preview & start now** — the system (optionally) **promotes all students to the next semester**, then creates a fee structure per class from the templates and bills every student,
   with due date = start date + the template's days. Students in the course's last semester graduate and are not billed. Starting is idempotent (nothing is ever billed twice).
3. Promotion cannot be undone and detaches students from their division — re-split divisions in *Timetable Setup* afterwards.

Existing database? `npm run db:migrate` adds the timetable and online-fee tables.

### Staff payroll (faculty + lab assistants), seniority and yearly increments

* **Two staff families, one payroll:** teaching **faculty** (professors) and **lab assistants** (own login role, portal = *My Salary*). Admin onboards both (User Onboarding → Lab assistants) with a **joining date**.
* **Seniority from years of service:** *Junior* (< 3 years, recently joined), *Mid-level* (3–9), *Senior* (10+ years, e.g. 10–20 years back). Shown next to every staff member.
* **Experience-based pay:** each rank has an *entry* salary and a *yearly increment %*. Pay = entry × (1 + increment)^(completed years). So the recently joined earn less and 10–20 year veterans earn more — in the demo a 1-year Assistant Professor nets ≈ ₹53k/month while a 20-year HOD nets ≈ ₹1.9 lakh.
* **Increments year by year:** Admin → Staff Payroll → *Yearly increments*: schedule a cycle (e.g. 1 April). On that date (checked hourly) or on demand, everyone with a **full year of service** gets their rank's % on basic, HRA and DA. It previews the new salaries first, applies once per person per cycle (safe under concurrency), and logs every change in the person's salary history. Payslips already generated are never altered.
* **Ranks** (Admin → *Ranks & scales*): faculty — Lecturer (Junior), Assistant, Associate, Senior Professor, HOD (one per department), Dean; lab — Lab Assistant (Junior), Senior Lab Assistant, Lab In-charge. Add or edit freely. A faculty rank cannot be given to a lab assistant and vice versa. “Apply pay scale” sets pay for the person's actual years of service.
* **Salary structure:** basic, HRA, DA, other allowance, PF (% of basic), tax (% of gross), other deduction. The **admin** adjusts it with a **mandatory reason** (immutable history; optimistic versioning stops two admins overwriting each other). The joining date can be corrected by the admin with a reason.
* **Monthly payroll** (Accountant or Admin → *Generate payroll*): one payslip per active staff member, a **snapshot** of that month's salary. The admin can adjust a pending payslip (unpaid leave, bonus, extra deduction, or recalculate); the **accountant disburses** individually or with *Pay all*. A paid payslip is frozen and can never be paid twice.
* **Who sees what:** admin and accountant see every salary; the accountant cannot change amounts and the admin cannot disburse (separation of duties); professors and lab assistants see **only their own** salary and payslips; students see nothing.
* Payroll records *that* salaries were paid; it does not move bank money. Tax is a flat percentage — add your statutory/TDS rules before relying on it for compliance.
* **Marksheet layout**: the student's *Marksheet* page is a university-style **Statement of Marks / Grade** per semester (course code, subject, credit, grade; grading-scheme box; current-semester SPI = Σ credit × grade points ÷ credits; cumulative CPI over all semesters; RESULT PASS/FAIL/AWAITED; print-ready) plus a separate **Mid-Semester Result** tab (marks as scored, e.g. 15 / 30, with a total). API: `GET /api/student/transcript`. University and practical marks are not shown on the marksheet (they only feed the grade). Admin → Grading has presets for the percentage scale and the older O+/A+/A… scale.
* **Academic history in the demo**: students now in semester 3 already have semesters 1 and 2 on record, and semester-5 students have 1–4 — each semester has its own subjects, exams and marks, so the Marksheet's semester dropdown shows a different statement per semester and the CPI accumulates across them. Those finished semesters have no teacher or weekly periods, so they never appear in timetables (`scripts/demo_history.sql`).
* **Complete student record**: Admin → **Students** (and *Full record* in the class teacher's student dialog) opens everything about one student — profile and family, **every semester** (academic year, division, class teacher of that year, each subject with its teacher, mid / university / practical / total, grade, attendance, SPI and running CPI), fees and payments, hostel, library loans, transport and placements. API: `GET /api/mentor/students/:id/record` (admin or the student's class teacher only; subject teachers get 403) and `GET /api/admin/students`. Finished semesters are kept in `student_semester_history` and `subjects.taught_by` (migration `011_history.sql`).
* **Semesters tab (Admin → Semesters)**: pick a department, create its semesters (1–8 in one click), then **link the subjects created in the Subjects tab** to each semester — as a compulsory subject, or as one option of a **choice group** (e.g. “Professional Elective I — each student chooses 1 of these 2”, with optional seat limits). Groups can be opened/closed. Students choose under **Choose Subjects** (exact number required, seats can never be over-booked, choices can be changed while the group is open and until marks exist); a chosen elective joins the student's subject roster, so attendance, marks, results and the full record pick it up. A subject of another semester is moved when linked (refused once it has marks or attendance; its timetable slots are cleared). API: `/api/admin/semesters…`, `GET/POST /api/student/electives`; migration `012_semesters.sql`.
* **Computer Engineering 7th-semester cohort — exactly the *Elective Data for 7th semester* sheet**: department **CE**, 647 students in divisions **A–G, P, Q** with the sheet's own names, enrolment numbers (`23BECE30001`, `224SBECE30006`, …) and each student's own Subject 1 (NLP / BT) and Subject 2 (IP / DS) choice. The sheet's remarks are kept as the student's *office remark* (shown in Admin → Students and the full record): *Detained*, *Detain in 7th Sem*, *Detain in 6th semester*, *Dropped and continue 5th sem*, and *Admission cancelled* (those two accounts are suspended). Only whitespace was tidied (double spaces) and `ip` read as `IP`; phone, date of birth, guardian and address are generated. Also 9 generated CE faculty (EMP2001–2009) as class teachers. The sheet's abbreviations are the real electives: **NLP** = Natural Language Processing and **BT** = Blockchain Technology (Elective 4), **IP** = Image Processing and **DS** = Distributed Systems (Elective 5). Seed: `scripts/demo_sem7.sql`, `demo_curriculum.sql`, `demo_sem7_divisions.sql`, `demo_sem7_students.sql`. Log in with the enrolment number and `Demo@12345`.
* **Fixed — tables freezing while loading**: every list (Admin → Students, Teachers, Users, …) used a shared `DataTable` that was given a brand-new empty array on every render while its data loaded; TanStack Table treated that as changed data, reset the page and re-rendered in an endless loop (~6,000 renders/second), so changing a department/semester filter could make the page unresponsive. `DataTable` now uses one stable empty array, never resets the page as a side effect of data identity (it resets only when you sort or filter), and steps back if the data shrinks below the current page. The Students list also keeps its old rows visible while a filter reloads.
* **Real curriculum for Computer Engineering, semesters 4–8** (from the shared *subject syllabus* folder — 50 syllabus PDFs): each subject has its code (`CT404-N` …), title, credits, **L-T-P hours** and the marks scheme read from its syllabus, plus a **Syllabus** link to the PDF (Admin → Subjects and Semesters, and the student's *Choose Subjects* page). **Choice groups** (each student picks 1): Elective 1 (sem 5, 5 options), Elective 2 and Elective 3 (sem 6, 5 + 6 options), Elective 4 and Elective 5 (sem 7, 4 + 3 options), Elective 6 (sem 8, 5 options). Credits add up to 23 / 24 / 24 / 24 / 24 per semester (compulsory + one pick per group). Semester 7 is the live one: Compiler Design, Cyber Security and Project 2 are compulsory. Admin can attach a syllabus link to any subject (https only). Seed: `scripts/demo_curriculum.sql`; migration `013_curriculum.sql`. Teachers for the sem-7 subjects are generated demo staff; semesters 4–6 and 8 have no teachers or students yet.
* **Several choice groups / several picks per group** (Admin → Semesters): *New choice group* adds another group to a semester (Elective 1, Elective 2, Elective 3 …); *Edit* on a group changes its name and **how many subjects each student must pick** (1 = a single choice, 2 = two subjects …). The number can never exceed the options in the group, and cannot be lowered while a student already holds more than that.
* **One-time details form on first login** (from the college's *Student Mentoring Book*; marks and academic tables are deliberately not asked): right after a student's first login (after the temporary-password change) the portal shows a full-page form instead of the dashboard. **Personal** — name as per 12th marksheet and as per Aadhaar card, Aadhaar number, date of birth, gender, blood group, height, weight, serious medical history, own photo. **Contact** — two phone numbers, two emails, permanent and local/hostel address, mode of transport, emergency contact. **Parents** — father and mother (name, occupation, two contacts, two emails, photo) and an optional local guardian. Plus the rules/code-of-conduct declaration. It is asked once (`needsDetails` in the login response); afterwards the student can correct it under **My Details**. Phone, email, date of birth, gender, blood group, address and guardian are kept in step with the existing profile fields. The **Aadhaar number** is validated (12 digits + Verhoeff check digit) and stored **AES-256-GCM encrypted** (`DATA_ENCRYPTION_KEY` — set a long random value in production and keep it; losing it makes stored numbers unreadable); students see it masked, and the admin and the class teacher see it in the student's full record as `XXXX XXXX 1234` with a **Show** button whose every use is written to the audit log. Other teachers cannot see it. API: `GET/PUT /api/student/details`, `POST /api/student/details/photo/{father|mother|guardian}`, `GET /api/mentor/students/:id/aadhaar`; migration `014_student_details.sql`. In the demo database every student is asked on first login (student `24CSE0002` already filled it in as a sample).
* **Interrupted first login** — whether the student sets the permanent password and leaves, loses the network, or closes the app, nothing is lost and nobody is skipped: *whether the details are done* lives on the server (`student_details.completed_at`), and every login, token refresh and `/auth/me` reports it as `needsDetails`, so the next login on any device goes straight back to the form. While the form is open, what has been typed is saved to the server as a **draft** every 1.5 s (never the Aadhaar number, never visible to teachers/admin), so it is restored on the next visit, even from another phone or computer; the form says “Draft saved” or “Offline — not saved yet”. A failed submit changes nothing (all-or-nothing) and can simply be sent again — a double tap or retry is safe. Devices re-sync with the server on start-up, when the app comes back to the front and when the network returns, so a device that still thinks the form is pending stops asking once it was completed elsewhere. `PUT /api/student/details/draft`.
* Existing database? `npm run db:migrate` adds the payroll, lab-assistant and increment tables; then add ranks/salaries in the UI.

### Divisions, subjects and who teaches what

* **Subjects** (Admin → Subjects) and **professors** are separate lists. A subject has no teacher on it.
* **Teachers** (Admin → Teachers) lists all teaching staff on their own page — designation, subjects taught per division, divisions they are class teacher of, timetable load, cabin — with links to their account, salary and teaching assignments.
* **Divisions** (Admin → Timetable Setup → Divisions): per department/semester. Every semester 1–8 is listed for each department (switch off “Show all semesters” to hide the ones with no students or subjects yet), so you can create divisions in advance. *Add divisions* creates several at once (A, B, C … for one department, for chosen semesters or all of them, optionally filling them with students); *Add* adds a single division to a class; *Split* divides all students evenly; students can be handed out **alphabetically** (first name then surname, surname then first name, or enrollment number — A gets the first block, B the next); each division can be **renamed**, have individual **students moved** in or out, or be deleted.
* **The subject ↔ teacher link is made only in Timetable manager → “Who teaches what”**: a matrix of subjects × divisions, each cell a professor (e.g. Data Structures: A → Dr. Sharma, B → Prof. Rao). Admins and professors the admin allowed for that department can edit it.
* Everything follows those assignments: the timetable generator (never double-books a teacher), attendance (taken per division), marks entry / Excel import (a professor sees only the divisions they teach), the professor's subject list and the student cabin finder.
* Changing a cell removes that division's lectures of the subject from the timetable (they were booked for the old teacher) — generate again afterwards.
* Existing database? `npm run db:migrate` adds `subject_division_professors` (`009_division_teachers.sql`).

### Class teachers (mentors) and who can see student details

* Every **division has one class teacher (mentor)**, set in Timetable manager → *Who teaches what* (top row of the grid) by the admin or a professor the admin allowed for that department.
* **Only the class teacher (and the admin) sees a division's students in full**: phone, email, guardian, address, photo, date of birth, fees due, full attendance and published marks — in the professor portal under **My Class**.
* **Subject teachers see only the student's name, enrollment number and attendance in the subjects they teach to that division.** Rosters sent to them contain just those fields; the student's phone number is not in the response at all. A professor with no link to the student gets nothing.
* **“Ask for more”:** a subject teacher opens the student, ticks what they need (contact, guardian, address, photo, full attendance & marks) and gives a reason. The request goes to that division's class teacher, who approves for 1–30 days, declines, or later withdraws the access. Approved access expires on its own and covers exactly the fields requested. Every request, approval, denial and withdrawal is written to the audit log.
* Students see their division and class teacher (with cabin) on their Digital ID.
* Existing database? `npm run db:migrate` adds `divisions.mentor_id` and `student_info_requests` (`010_mentors.sql`); assign class teachers afterwards.

### Results: 150 marks = Mid-Sem 30 + University (Final) 70 + Practical 50

* Every subject has up to three exams — **Mid-Sem (30)**, **University (Final) (70)** and **Practical (50)**. “University exam” and “final exam” are the *same* exam; the database allows only one of each kind per subject. Subjects without a practical are scaled onto the 150 scale by proportion.
* **What a student sees** (Student → Marksheet): the **Mid-Sem marks** as scored (e.g. 15 / 30), the **University (Final) marks** (e.g. 52 / 70, can be switched off) and the **final grade**. **Practical marks are never sent to students** — they only count towards the grade. The 150 total is hidden by default too (showing it would let students subtract the practical).
* **Grade bands** (editable in Admin → **Grading**): the 150 marks are treated as **100 %** and the grade is given on that percentage — **A+ 90–100 %, A 80–89 %, A- 70–79 %, B+ 60–69 %, B 50–59 %, B- 40–49 %, F below 40 %** (grade points 10, 9, 8, 7, 6, 5, 0). The marksheet shows these percentage bands, never raw marks like 140–150. The old O+/A+/A scale is still available as a preset.
* **A grade appears only when all three exams are released and marked.** Mid-Sem marks show as soon as that exam is released; until the rest is ready the subject shows “Result awaited” / “Being finalised”.
* **Admin → Master Data → Exams → Standard exams** creates Mid-Sem + University (Final) + Practical for a whole class in one go, with the maximums from Grading. Each exam has its own “Results visible” switch (use it for result-release day).
* The class teacher and the admin see the full breakdown (mid, university, practical, total, grade); other teachers see none of it unless the class teacher approves “Full attendance & marks”, and then only the student-style view.
* Existing database? `npm run db:migrate` (adds the one-exam-per-kind rule and the default grading settings). The demo has semester-3 results released and semester-5 mid-sem only.

### Excel templates
Download from *Admin → Bulk Excel Import* (or `GET /api/excel/template/{students|professors|marks}`).

| Kind | Columns (header row must match) |
|---|---|
| students | `full_name, email, phone, department_code, semester, batch_year, dob, guardian_name, guardian_phone, address` |
| professors | `full_name, email, phone, department_code, designation` |
| marks | `enrollment_no, marks` (upload against one exam) |

Rules: ≤ 1000 rows and ≤ 5 MB, `.xlsx` only (magic bytes checked), dates `YYYY-MM-DD`, duplicates inside the file are rejected.
**Validate-only** mode shows every bad row; a file with *any* error imports *nothing*. Imported students/professors get generated IDs and
one-time passwords (shown once, downloadable as CSV) and stay **pending** until verified.

---

## 3. Security model

| Concern | Implementation |
|---|---|
| AuthN | HS256 JWT access (15 m) + refresh (7 d) with separate secrets and a `typ` claim; algorithm pinned; bcrypt (cost 10) |
| Revocation | `users.token_version` — bumped on logout, password change/reset, suspension; checked on every request (5 s in-memory TTL cache, see §5) |
| Temp passwords | 12-char CSPRNG, stored hashed, `must_change_password` blocks **every** API except `/auth/me`, `/auth/change-password`, `/auth/logout` |
| Lockout / enumeration | 5-8 failed logins → 15 min lock; identical error for unknown user vs bad password; constant-time dummy compare; status revealed only after a correct password |
| RBAC + IDOR | `requireRole()` per router; professors can only touch **their** subjects/exams (`assertSubjectAccess/ExamAccess`); every student query is keyed to `req.user.id`; foreign ids return 404/403 |
| Input | Zod on every route; `.strict()` bodies reject unknown/privileged fields (mass-assignment); LIKE wildcards escaped; all SQL parameterised |
| Money & attendance races | `SELECT … FOR UPDATE` on the invoice, `CHECK (paid_amount <= amount)`, `Idempotency-Key` replay table, unique `(subject, date, slot)` sessions |
| Uploads | In-memory, size-capped, **magic-byte sniffed** (PNG/JPG/WebP/ICO only — SVG refused), random filenames, served with `nosniff` + sandbox CSP |
| Branding settings | colours must be `#rrggbb`; asset URLs must be `/uploads/branding/…` (blocks `javascript:`/external URLs); announcement is plain text |
| Four-eyes | A new *admin* account must be verified by a different admin |
| Headers / errors | Helmet + CSP, CORS allow-list, no stack traces, DB errors mapped to generic messages |
| Audit | `audit_log` for onboarding, verification, fees, marks, seating, settings |

Run `npm test` — `backend/tests/security_api.test.js` exercises the above against a real database
(forged/`alg:none` tokens, role & IDOR probes, SQLi strings, mass-assignment, temp-password lifecycle, 12-way parallel payments,
duplicate idempotency keys, concurrent seat swaps, SVG-as-PNG upload, formula injection guard, error leakage…).

---

## 4. PostgreSQL & server tuning (target: 4-5 k concurrent users)

> **Honest status:** the code is built for this profile (pooled connections, no N+1, set-based writes, auth cache, clustering, indexes), and the
> concurrency-sensitive paths are covered by tests — but **it has not been load-tested at 5 000 users in this repository**.
> Run your own test (§4.4) on production-like hardware before launch day.

### 4.1 Sizing
* 5 k *active* users ≈ 300-800 req/s peak for this kind of app. Run **one worker per CPU core**: `CLUSTER_WORKERS=max`.
* Connection budget: `CLUSTER_WORKERS × DB_POOL_MAX` must stay below `max_connections` (minus admin headroom).
  e.g. 8 workers × 20 = 160 → set `max_connections = 200`. For more, put **PgBouncer** (transaction mode) in front.
* bcrypt is CPU-bound (≈ 60-80 ms at cost 10). A login spike of 5 000 users is ≈ 6 CPU-minutes — spread over 8 cores that's under a minute.
  Staggered logins (tokens last 15 min + silent refresh) are fine; for sub-second mass logins add cores or lower `BCRYPT_ROUNDS` to 9.

### 4.2 `postgresql.conf` starting point (16 GB RAM / 8 vCPU box, SSD)
```conf
max_connections = 200
shared_buffers = 4GB
effective_cache_size = 11GB
work_mem = 16MB
maintenance_work_mem = 512MB
wal_compression = on
checkpoint_completion_target = 0.9
random_page_cost = 1.1
effective_io_concurrency = 200
idle_in_transaction_session_timeout = 60s
statement_timeout = 30s            # the app also sets a per-connection timeout (DB_STATEMENT_TIMEOUT_MS)
```
Autovacuum defaults are fine; for the busiest tables consider
`ALTER TABLE attendance_records SET (autovacuum_vacuum_scale_factor = 0.05);`.
Back up with `pg_dump` / WAL archiving; the schema has no state outside Postgres except `backend/uploads/`.

### 4.3 Deployment topology
```
browsers ─► nginx / load balancer (TLS, gzip, static cache, TRUST_PROXY=1)
              └─► node cluster (CLUSTER_WORKERS=max) ─► PgBouncer ─► PostgreSQL
```
* Set `NODE_ENV=production` (refuses default/short JWT secrets) and `TRUST_PROXY=1` behind a proxy.
* **Rate limits are per worker, in memory.** Effective ceiling = limit × workers. For exact global limits plug a shared store
  (e.g. `rate-limit-redis`) into `middleware/limits.js`. `GLOBAL_RATE_MAX` is per **IP** — a college behind one NAT address needs it high (default 3000/min).
* **Auth cache:** revocation takes effect on the worker that handled the change immediately and on others within `AUTH_CACHE_TTL_MS` (5 s). Set to `0` for strict, at the cost of one tiny indexed query per request.
* Serve `/uploads` from object storage/CDN at scale; the Express static handler is fine for branding images and ID photos.
* **Result-release day:** keep `exams.published = false` until ready, then flip it from *Master Data → Exams*. The student marksheet is one indexed query per user.

### 4.4 Load-test recipe
```bash
# (use a staging DB; set RATE_LIMIT_DISABLED=1 or raise the limits first)
TOKEN=$(curl -s localhost:4000/api/auth/login -H 'content-type: application/json' \
        -d '{"identifier":"24CSE0001","password":"Demo@12345"}' | jq -r .accessToken)
npx autocannon -c 1000 -d 30 -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/student/marks
```
Watch `pg_stat_activity`, event-loop lag and p99. Mix endpoints (attendance, fees) with a tool like k6 for realistic traffic.

---

## 5. Project layout

```
database/   college_portal_no_demo.sql (DDL, constraints, indexes, trigger, default white-label settings)
            college_portal.sql         (same + demo data; generated)
backend/src app.js  server.js  config.js  db.js
            middleware/ auth · rbac · validate · idempotency · limits
            routes/     auth · public · admin · excel · professor · student · accountant · search
            services/   onboardingService · excelService · themeService
            lib/academics.js   (pure GPA / attendance / ledger / seating logic)
backend/tests  unit.test.js  security_api.test.js
frontend/src context/ThemeContext (live CSS-variable theming) · AuthContext
            components/ui (shadcn-style primitives) · components/layout (Sidebar, Topbar, Ctrl+K)
            portals/{auth,admin,professor,student,accountant}
```

How white-labelling works: `ThemeContext` fetches `/api/public/settings` on boot, writes `--primary`, `--accent`, `--radius`,
density and sidebar style into CSS variables (Tailwind colours are `rgb(var(--primary) / <alpha>)`), sets the `<title>` and favicon,
and exposes module toggles. The Portal Customizer feeds an unsaved draft into the same context, so the whole UI previews live.

---

## 6. Testing

```bash
createdb college_portal_test
echo 'TEST_DATABASE_URL=postgres://USER@localhost:5432/college_portal_test' >> .env
npm run db:build-demo && npm test
```
⚠️ The API test suite **drops and recreates the `public` schema of `TEST_DATABASE_URL`** — never point it at real data.
Without `TEST_DATABASE_URL` the database-backed suite is skipped and only unit tests run.

## 7. First admin on an empty (no-demo) database

```bash
node -e "console.log(require('bcryptjs').hashSync('ChangeMe#2026',10))"      # run inside backend/
```
```sql
INSERT INTO users (role, login_id, full_name, password_hash, must_change_password, status, verified_at)
VALUES ('admin', 'admin', 'Portal Administrator', '<hash from above>', true, 'active', now());
```
The first login forces a password change.

## 8. Known limitations / next steps
* Online payments use a real signed-gateway flow (Razorpay adapter) but the live provider call is untested here — see the Fees section. Refunds are done in the gateway dashboard.
* No email/SMS delivery — one-time passwords are handed over by the admin (screen/CSV/print).
* Single college per deployment (settings are global, not multi-tenant).
* Tokens are stored in `localStorage` (protected by a strict CSP); move to httpOnly cookies + CSRF tokens if your threat model requires it.
* The SheetJS `xlsx` dependency is pinned to the patched build from `cdn.sheetjs.com` (the npm registry copy has known CVEs). Keep it updated manually.

## Asking another division's class teacher for its students

A professor who does not teach a division (and is not its class teacher) cannot see its students. To get access:

1. **Professor → Other Classes** lists every division with its class teacher. **Request access** asks for the whole division, with a reason, and optionally for extra details (phone & email, guardian, address, photo, attendance & marks).
2. The division's class teacher sees it under **My Class → Information requests → Whole-division requests**. They can approve for 1–30 days, untick any extra field they don't want to share, add a note, or decline. They can withdraw the access at any time.
3. While approved the professor sees each student's name, enrolment number and attendance, plus only the approved extra fields. The full record, Aadhaar, fees and marks stay with the class teacher and admin. When the time is up the access ends by itself.

Every request, approval, decline and withdrawal is written to the audit log. Database: `database/migrations/015_division_access.sql`. Tests: `backend/tests/division_access.test.js`.

## Demo history for Computer Engineering semester-7 students

Every CE student now in semester 7 has semesters 1–6 on record (`scripts/demo_ce_history.sql`): published marks, the academic year, division and class teacher of each semester. The Marksheet page shows each semester's statement with its **SPI** and the running **CPI**. Semesters 1–3 use sample subjects (only 4–8 came from the syllabus folder); 4–6 use the real subjects, and for semesters 5–6 each student has marks only for their own elective choice. Results differ from student to student.

## Changing your password

Every signed-in user (student, professor, admin, accountant, lab assistant) has a key icon in the top bar. It opens **Change password**: enter the current password, then the new one twice (8+ characters with upper and lower case, a number and a symbol). The server checks the current password, signs every other device out, keeps you signed in here, and writes the change to the audit log.

## Permanent divisions (A stays A for the whole degree)

A student's division is given **once**, at admission (Timetable Setup → fill students who have no division), and then stays with them.

- **Promotion carries it forward.** When a term starts with "promote students", every student moves up with the same division name (A in semester 3 → A in semester 4). Missing next-semester divisions are created, and a new division takes the class teacher of the old one. Nobody has to be re-split each semester.
- **Nothing re-assigns it.** "Re-split all students" is gone; auto-split and bulk create only place students who have no division. The move-students dialog only allows students with no division or detained students.
- **Detained students are the only exception.** Admin → Students → **Detain** marks a student as held back. Promotion skips them (the preview and summary show how many were held back) and their division is untouched. After the junior batch arrives, **Choose division** lets the admin pick their new division once; that ends the detention and the division is fixed again. **Not detained after all** undoes a mistaken mark.
- Every detention and division change is in the audit log (`student.detain`, `student.undetain`, `division.assign`).

Database: `database/migrations/016_division_lock.sql` (`detained`, `detained_at`, `detained_note` on `student_profiles`). Tests: `backend/tests/permanent_division.test.js`.

## Timetable Setup: new admissions and batches

- **New admissions** (first tab) shows only semester 1, the new intake, for every department. Create divisions and split the new students once; they keep that division for the whole degree. Later semesters are never listed here.
- **Batches & classes** (second tab) lists every admission batch under its programme, labelled by its years: a 4-year degree admitted in 2025 is **2025–29**, a 3-year BCA or diploma **2025–28**, a 2-year MCA **2025–27**. The length comes from the programme's duration in Master Data. Each batch shows its current semester, its divisions with student counts, and any students without a division or detained. Click a batch to see its student list with semester and division.

## Demo data for every semester

`npm run db:demo-full` fills gaps on top of the demo data (it is also run by `npm run db:demo` / `db:reset`, and is safe to run again):

- at least 10 students in every semester 1–8 of every department, each in a division
- subjects for every semester (CSE/ECE/ME 6–8 are sample subjects), each with a teacher; 12 faculty per department (24 for CE) and 20 extra classrooms
- divisions with class teachers, and different teachers across divisions
- mark sheets for every finished semester (SPI/CPI), Mid-Sem marks for the running one

Sample logins (password `Demo@12345`): student `23BCSE8161` (CSE, semester 8 — or whatever semester your database has promoted them to), teacher `EMP3101`.

## Promotion (class by class, after final results)

Classes finish their exams at different times, so **Admin → Promotion** works on one department + semester at a time.

- Each student is listed with SPI, uncleared failed subjects, attendance / fee warnings (warnings never block) and a suggested decision: **Promote**, **Detain** (more failed subjects than the limit) or **Leave as is** (final results not all published).
- The limit ("detain when failed subjects are more than N", default 2) is set on the same page. All uncleared failed subjects count, including earlier semesters.
- The admin can change any decision (a reason is required) and then confirms. Promoted students keep their division and class teacher; in the final semester they are marked graduated (no further fee invoices).
- **Demote** (per student, or from Recent decisions) sends a student one semester back, with a reason.
- Students see a notice on their portal until they close it.
- Semester & Fees now only creates fee invoices; the "promote all students" switch is gone from that screen.

Database: `database/migrations/017_promotion.sql`. Tests: `backend/tests/promotion.test.js`.
