-- ---- Full demo: every department has students, subjects, teachers, class teachers, divisions and mark sheets for semesters 1-8 ----
-- Applied on top of the demo dataset (npm run db:demo-full). Only fills what is missing, so it is safe to run again.
BEGIN;

-- 1. Subjects for the semesters that had none
INSERT INTO subjects (dept_id, code, name, semester, credits)
SELECT d.id, v.code, v.name, v.sem, v.cr FROM (VALUES
 ('CSE','CS601','Compiler Design',6,4),('CSE','CS602','Web Technologies',6,4),('CSE','CS603','Information Security',6,3),('CSE','CS604','Software Project Management',6,3),
 ('CSE','CS701','Distributed Computing',7,4),('CSE','CS702','Data Mining',7,4),('CSE','CS703','Mobile Application Development',7,3),('CSE','CS704','Professional Ethics',7,3),
 ('CSE','CS801','Major Project',8,6),('CSE','CS802','Industrial Internship',8,4),('CSE','CS803','Blockchain Fundamentals',8,3),('CSE','CS804','Entrepreneurship',8,3),
 ('ECE','EC601','Antennas and Wave Propagation',6,4),('ECE','EC602','Digital Signal Processing',6,4),('ECE','EC603','Power Electronics',6,3),('ECE','EC604','Instrumentation',6,3),
 ('ECE','EC701','Optical Communication',7,4),('ECE','EC702','Wireless Networks',7,4),('ECE','EC703','Microwave Engineering',7,3),('ECE','EC704','Professional Ethics',7,3),
 ('ECE','EC801','Major Project',8,6),('ECE','EC802','Industrial Internship',8,4),('ECE','EC803','Satellite Communication',8,3),('ECE','EC804','Entrepreneurship',8,3),
 ('ME','ME601','Machine Design',6,4),('ME','ME602','Heat Transfer',6,4),('ME','ME603','CAD / CAM',6,3),('ME','ME604','Operations Research',6,3),
 ('ME','ME701','Refrigeration and Air Conditioning',7,4),('ME','ME702','Automobile Engineering',7,4),('ME','ME703','Mechatronics',7,3),('ME','ME704','Professional Ethics',7,3),
 ('ME','ME801','Major Project',8,6),('ME','ME802','Industrial Internship',8,4),('ME','ME803','Renewable Energy',8,3),('ME','ME804','Entrepreneurship',8,3)
) AS v(dcode, code, name, sem, cr) JOIN departments d ON d.code = v.dcode
WHERE NOT EXISTS (SELECT 1 FROM subjects s WHERE s.code = v.code);

-- 2. Enough teachers to run every semester at once: 12 per department (24 for Computer Engineering, which has far more students)
CREATE TEMP TABLE _hire ON COMMIT DROP AS
SELECT d.id AS dept_id, 'EMP' || (3000 + d.id * 100 + k) AS login, k,
       (ARRAY['Dr.','Prof.'])[1 + (k % 2)] || ' ' || (ARRAY['Rakesh','Sunita','Amit','Falguni','Nilesh','Rupal','Sanjay','Komal','Mehul','Dipti','Tushar','Shweta','Paresh','Hiral','Ketan','Jalpa','Vipul','Asha','Bhavesh','Krupa'])[1 + ((d.id * 3 + k) % 20)] || ' ' ||
       (ARRAY['Patel','Shah','Mehta','Joshi','Desai','Trivedi','Parikh','Bhatt','Vora','Dholakia','Sheth'])[1 + ((d.id * 5 + k * 2) % 11)] AS full_name
FROM departments d CROSS JOIN LATERAL generate_series(1, CASE WHEN d.code = 'CE' THEN 24 ELSE 12 END - (SELECT count(*)::int FROM professor_profiles pp WHERE pp.dept_id = d.id)) k;
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'professor', login, lower(login) || '@demo.college.edu', full_name, '93' || lpad((dept_id * 1000 + k)::text, 8, '0'), '__DEMO_HASH__', false, 'active', now() FROM _hire ON CONFLICT DO NOTHING;
INSERT INTO professor_profiles (user_id, dept_id, designation, rank_id, joining_date)
SELECT u.id, h.dept_id, r.name, r.id, current_date - (h.k % 8 + 1) * 365
FROM _hire h JOIN users u ON u.login_id = h.login JOIN faculty_ranks r ON r.name = CASE WHEN h.k % 4 = 0 THEN 'Associate Professor' ELSE 'Assistant Professor' END
WHERE NOT EXISTS (SELECT 1 FROM professor_profiles pp WHERE pp.user_id = u.id);
INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction)
SELECT u.id, r.base_salary, round(r.base_salary * r.hra_percent / 100, 2), round(r.base_salary * r.da_percent / 100, 2), 2000, 12, 5, 0
FROM _hire h JOIN users u ON u.login_id = h.login JOIN professor_profiles pp ON pp.user_id = u.id JOIN faculty_ranks r ON r.id = pp.rank_id ON CONFLICT DO NOTHING;

CREATE TEMP TABLE _prof ON COMMIT DROP AS
SELECT pp.dept_id, array_agg(pp.user_id ORDER BY u.login_id) AS ids FROM professor_profiles pp JOIN users u ON u.id = pp.user_id AND u.status = 'active' GROUP BY pp.dept_id;

-- A teacher for every subject. Weekly lectures for subjects that had none (of an elective group only as many options as a student picks).
UPDATE subjects s SET professor_id = p.ids[1 + (x.n % cardinality(p.ids))],
       weekly_periods = CASE WHEN s.weekly_periods > 0 THEN s.weekly_periods
                             WHEN s.group_id IS NULL AND s.kind = 'core' THEN 3
                             WHEN x.in_group <= COALESCE((SELECT pick_count FROM elective_groups g WHERE g.id = s.group_id), 0) THEN 3 ELSE 0 END
FROM (SELECT id, row_number() OVER (PARTITION BY dept_id ORDER BY semester, code)::int AS n, row_number() OVER (PARTITION BY group_id ORDER BY code)::int AS in_group FROM subjects) x, _prof p
WHERE x.id = s.id AND p.dept_id = s.dept_id AND s.professor_id IS NULL;

-- 3. Divisions A and B for every class that has none, each with a class teacher
INSERT INTO divisions (dept_id, semester, name)
SELECT p.dept_id, g, n FROM _prof p CROSS JOIN generate_series(1, 8) g CROSS JOIN (VALUES ('A'), ('B')) v(n)
WHERE NOT EXISTS (SELECT 1 FROM divisions dv WHERE dv.dept_id = p.dept_id AND dv.semester = g)
ON CONFLICT DO NOTHING;
UPDATE divisions dv SET mentor_id = p.ids[1 + ((dv.semester * 2 + ascii(dv.name)) % cardinality(p.ids))]
FROM _prof p WHERE p.dept_id = dv.dept_id AND dv.mentor_id IS NULL;

-- share the load: other divisions of a class get other teachers (only for subjects nobody has arranged by hand)
INSERT INTO subject_division_professors (subject_id, division_id, professor_id)
SELECT s.id, v.id, p.ids[1 + ((array_position(p.ids, s.professor_id) - 1 + v.i) % cardinality(p.ids))]
FROM subjects s JOIN _prof p ON p.dept_id = s.dept_id
JOIN (SELECT id, dept_id, semester, row_number() OVER (PARTITION BY dept_id, semester ORDER BY name)::int - 1 AS i FROM divisions) v ON v.dept_id = s.dept_id AND v.semester = s.semester AND v.i > 0
WHERE s.weekly_periods > 0 AND array_position(p.ids, s.professor_id) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM subject_division_professors a WHERE a.subject_id = s.id)
ON CONFLICT DO NOTHING;

-- enough classrooms for every class to run
INSERT INTO rooms (name, capacity) SELECT 'Block D-' || (100 + g), 80 FROM generate_series(1, 20) g ON CONFLICT DO NOTHING;

-- 4. At least 10 students in every semester of every department (password: Demo@12345)
CREATE TEMP TABLE _new ON COMMIT DROP AS
SELECT d.id AS dept_id, g AS sem, 2026 - (g - 1) / 2 AS batch, k,
       lpad(((2026 - (g - 1) / 2) % 100)::text, 2, '0') || 'B' || d.code || (8000 + g * 20 + k)::text AS login,
       (ARRAY['Aarav','Diya','Vivaan','Anaya','Ishaan','Meera','Kabir','Riya','Arjun','Sana','Dhruv','Tara','Yash','Nisha','Om','Pooja','Harsh','Kavya','Neel','Isha'])[1 + ((d.id * 7 + g * 3 + k) % 20)] || ' ' ||
       (ARRAY['Patel','Shah','Mehta','Joshi','Desai','Trivedi','Parmar','Solanki','Bhatt','Chauhan','Rana','Vyas','Pandya'])[1 + ((d.id * 5 + g * 11 + k * 3) % 13)] AS full_name
FROM departments d JOIN _prof p ON p.dept_id = d.id CROSS JOIN generate_series(1, 8) g
CROSS JOIN LATERAL generate_series(1, 10 - (SELECT count(*)::int FROM student_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.dept_id = d.id AND sp.semester = g AND u.status = 'active')) k;
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'student', login, lower(login) || '@students.demo.college.edu', full_name, '96' || lpad((dept_id * 100000 + sem * 100 + k)::text, 8, '0'), '__DEMO_HASH__', false, 'active', now()
FROM _new ON CONFLICT DO NOTHING;
INSERT INTO student_profiles (user_id, enrollment_no, dept_id, semester, batch_year, dob, guardian_name, guardian_phone, address, blood_group, program_id)
SELECT u.id, n.login, n.dept_id, n.sem, n.batch, make_date(n.batch - 18, 1 + (n.k % 12), 1 + (n.k * 3 % 27)), 'Guardian of ' || split_part(n.full_name, ' ', 2),
       '95' || lpad((n.dept_id * 100000 + n.sem * 100 + n.k)::text, 8, '0'), (n.k * 7 + n.sem) || ', Campus Road, Gandhinagar', (ARRAY['A+','B+','O+','AB+','O-','A-'])[1 + (n.k % 6)],
       (SELECT id FROM programs WHERE dept_id = n.dept_id ORDER BY id LIMIT 1)
FROM _new n JOIN users u ON u.login_id = n.login WHERE NOT EXISTS (SELECT 1 FROM student_profiles sp WHERE sp.user_id = u.id);

-- students without a division get one (spread over the class's divisions)
UPDATE student_profiles sp SET division_id = d.ids[1 + (x.n % cardinality(d.ids))]
FROM (SELECT sp2.user_id, row_number() OVER (PARTITION BY sp2.dept_id, sp2.semester ORDER BY sp2.enrollment_no)::int AS n
        FROM student_profiles sp2 JOIN users u ON u.id = sp2.user_id AND u.status = 'active' WHERE sp2.division_id IS NULL) x,
     (SELECT dept_id, semester, array_agg(id ORDER BY name) AS ids FROM divisions GROUP BY 1, 2) d
WHERE x.user_id = sp.user_id AND d.dept_id = sp.dept_id AND d.semester = sp.semester;

-- 5. Which subjects each student takes, in every semester up to their current one:
--    compulsory ones, plus for each elective group their registration (or, when they have none, a pick of their own)
CREATE TEMP TABLE _takes ON COMMIT DROP AS
SELECT sp.user_id AS student_id, sp.semester AS current_sem, s.id AS subject_id, s.semester
FROM student_profiles sp JOIN users u ON u.id = sp.user_id AND u.status = 'active'
JOIN subjects s ON s.dept_id = sp.dept_id AND s.semester <= sp.semester
LEFT JOIN elective_groups g ON g.id = s.group_id
WHERE (s.group_id IS NULL AND s.kind = 'core')
   OR EXISTS (SELECT 1 FROM registrations r WHERE r.student_id = sp.user_id AND r.subject_id = s.id AND r.status = 'registered')
   OR (s.group_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM registrations r JOIN subjects s3 ON s3.id = r.subject_id WHERE r.student_id = sp.user_id AND s3.group_id = s.group_id AND r.status = 'registered')
       AND (SELECT count(*) FROM subjects s2 WHERE s2.group_id = s.group_id AND abs(hashtext(sp.user_id::text || s2.id::text)) < abs(hashtext(sp.user_id::text || s.id::text))) < g.pick_count);
INSERT INTO registrations (student_id, subject_id, status)
SELECT t.student_id, t.subject_id, 'registered' FROM _takes t JOIN subjects s ON s.id = t.subject_id
WHERE s.group_id IS NOT NULL AND t.semester = t.current_sem ON CONFLICT DO NOTHING;

-- 6. Exams: Mid-Sem 30 + University 70, plus a 50-mark practical for subjects of 4+ credits
INSERT INTO exams (name, subject_id, kind, exam_date, start_time, max_marks, published)
SELECT x.name, s.id, x.kind, current_date - (9 - s.semester) * 150 - x.off, '10:00', x.mx, true
FROM subjects s CROSS JOIN (VALUES ('Mid-Sem','midterm',30,30),('University (Final) Exam','endsem',70,0),('Practical','practical',50,-3)) AS x(name, kind, mx, off)
WHERE (x.kind <> 'practical' OR s.credits >= 4) AND NOT EXISTS (SELECT 1 FROM exams e WHERE e.subject_id = s.id AND e.kind = x.kind);

-- 7. Marks: every finished semester that has none yet gets a full result; the running semester gets Mid-Sem marks only
INSERT INTO marks (exam_id, student_id, marks)
SELECT e.id, t.student_id,
       round(e.max_marks * greatest(42, least(98,
         52 + abs(hashtext(t.student_id::text)) % 41 + (abs(hashtext(t.student_id::text || t.subject_id::text)) % 15 - 7) + (abs(hashtext(t.student_id::text || e.id::text)) % 9 - 4))) / 100.0)
FROM _takes t JOIN exams e ON e.subject_id = t.subject_id AND e.published
WHERE (t.semester < t.current_sem AND NOT EXISTS (
         SELECT 1 FROM marks m JOIN exams e2 ON e2.id = m.exam_id JOIN subjects s2 ON s2.id = e2.subject_id WHERE m.student_id = t.student_id AND s2.semester = t.semester))
   OR (t.semester = t.current_sem AND e.kind = 'midterm')
ON CONFLICT (exam_id, student_id) DO NOTHING;

-- 8. Each finished semester: academic year, division and class teacher
INSERT INTO student_semester_history (student_id, semester, academic_year, division_name, mentor_id)
SELECT sp.user_id, g, (sp.batch_year + (g - 1) / 2) || '-' || right((sp.batch_year + (g - 1) / 2 + 1)::text, 2), dv.name, dv.mentor_id
FROM student_profiles sp JOIN users u ON u.id = sp.user_id AND u.status = 'active' JOIN divisions dv ON dv.id = sp.division_id
CROSS JOIN LATERAL generate_series(1, sp.semester - 1) g
ON CONFLICT DO NOTHING;

COMMIT;
