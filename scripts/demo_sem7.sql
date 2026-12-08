-- ---- Computer Engineering, 7th semester (modelled on the "Elective Data for 7th semester" sheet) ----
-- 9 divisions (A-G, P, Q), 647 students with the sheet's own names, enrolment numbers (23BECE30001 …) and elective choices
-- (Subject 1 = NLP or BT, Subject 2 = IP or DS). Only phones, dates of birth, guardians and addresses are generated.
INSERT INTO departments (code, name) VALUES ('CE', 'Computer Engineering');
INSERT INTO programs (dept_id, code, name, duration_semesters, total_credits) SELECT id, 'BE-CE', 'B.E. Computer Engineering', 8, 160 FROM departments WHERE code = 'CE';
INSERT INTO semester_plans (dept_id, semester) SELECT d.id, g FROM departments d CROSS JOIN generate_series(1, 8) g WHERE d.code = 'CE' ON CONFLICT DO NOTHING;
INSERT INTO rooms (name, capacity) SELECT 'CE Hall ' || g, 80 FROM generate_series(1, 9) g;

-- 9 faculty for the department (one class teacher per division), with seniority-based pay like everyone else
INSERT INTO users (role, login_id, email, full_name, phone, password_hash, must_change_password, status, verified_at)
SELECT 'professor', 'EMP' || (2000 + g), 'ceprof' || g || '@demo.college.edu',
       (ARRAY['Dr. Hemant Trivedi','Prof. Nirali Shah','Dr. Jignesh Pandya','Prof. Bhavna Desai','Dr. Kunal Raval','Prof. Mansi Joshi','Dr. Chirag Vyas','Prof. Hetal Amin','Dr. Parth Dave'])[g],
       '90000002' || lpad(g::text, 2, '0'), '__DEMO_HASH__', false, 'active', now()
FROM generate_series(1, 9) g;
INSERT INTO professor_profiles (user_id, dept_id, designation, rank_id, joining_date)
SELECT u.id, (SELECT id FROM departments WHERE code = 'CE'), r.name, r.id,
       current_date - ((CASE x.n WHEN 1 THEN 19 WHEN 2 THEN 14 WHEN 3 THEN 12 WHEN 4 THEN 9 WHEN 5 THEN 7 ELSE x.n - 5 END) * 365 + 30)::int
FROM (SELECT id, login_id, row_number() OVER (ORDER BY login_id) n FROM users WHERE login_id LIKE 'EMP2%' AND role = 'professor') x
JOIN users u ON u.id = x.id
JOIN faculty_ranks r ON r.name = CASE WHEN x.n = 1 THEN 'Head of Department (HOD)' WHEN x.n <= 3 THEN 'Senior Professor' WHEN x.n <= 5 THEN 'Associate Professor' ELSE 'Assistant Professor' END;
INSERT INTO salary_structures (professor_id, basic, hra, da, other_allowance, pf_percent, tax_percent, other_deduction, updated_by)
SELECT sd.user_id, round(r.base_salary * power(1 + r.increment_percent / 100, y.years), 2),
       round(r.base_salary * power(1 + r.increment_percent / 100, y.years) * r.hra_percent / 100, 2),
       round(r.base_salary * power(1 + r.increment_percent / 100, y.years) * r.da_percent / 100, 2), 2000, 12, CASE WHEN r.level >= 4 THEN 10 ELSE 5 END, 0, (SELECT id FROM users WHERE login_id = 'admin')
FROM staff_directory sd JOIN faculty_ranks r ON r.id = sd.rank_id JOIN users u ON u.id = sd.user_id,
     LATERAL (SELECT extract(year FROM age(current_date, sd.joining_date))::int AS years) y
WHERE u.login_id LIKE 'EMP2%';
INSERT INTO payslips (run_id, professor_id, rank_name, basic, hra, da, other_allowance, pf, tax, other_deduction, pf_percent, tax_percent, gross, deductions, net, status, paid_at, paid_by, payment_mode, reference)
SELECT (SELECT max(id) FROM payroll_runs), s.professor_id, r.name, s.basic, s.hra, s.da, s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2), round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2), s.other_deduction, s.pf_percent, s.tax_percent,
       s.basic + s.hra + s.da + s.other_allowance,
       round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction,
       (s.basic + s.hra + s.da + s.other_allowance) - (round(s.basic * s.pf_percent / 100, 2) + round((s.basic + s.hra + s.da + s.other_allowance) * s.tax_percent / 100, 2) + s.other_deduction),
       'paid', now() - interval '3 days', (SELECT id FROM users WHERE login_id = 'acc01'), 'bank_transfer', 'NEFT-DEMO-' || substr(s.professor_id::text, 1, 6)
FROM salary_structures s JOIN staff_directory sd ON sd.user_id = s.professor_id JOIN faculty_ranks r ON r.id = sd.rank_id JOIN users u ON u.id = s.professor_id WHERE u.login_id LIKE 'EMP2%';
