// @ts-check
(function () {
    'use strict';

    const parseGroups = (exercise) => {
        if (!exercise?.gruplar) return {};
        if (typeof exercise.gruplar === 'object') return exercise.gruplar;
        try {
            return JSON.parse(exercise.gruplar);
        } catch (error) {
            console.warn('[Exercise domain] Invalid exercise metadata:', exercise.ad, error);
            return {};
        }
    };

    const normalize = (exercise) => {
        const groups = parseGroups(exercise);
        return {
            ...groups,
            bodyPart: exercise.body_part || groups.bodyPart || '',
            classification: exercise.classifications?.length
                ? exercise.classifications
                : (groups.classification || []),
            style: exercise.style || groups.style || '',
            drill: exercise.drill || groups.drill || '',
            rank: groups.rank || '',
            level: exercise.difficulty || groups.level || '',
            branch: exercise.brans || groups.branch || 'Fitness',
            muscles: groups.muscles || [],
            styles: groups.styles || [],
            equipment: groups.equipment || ''
        };
    };

    const matchesFilters = (exercise, filters) => {
        const metadata = normalize(exercise);
        const equipment = metadata.equipment.split(',').map(item => item.trim());
        return (!filters.bodyPart || metadata.bodyPart === filters.bodyPart) &&
            (!filters.classification || metadata.classification.includes(filters.classification)) &&
            (!filters.muscle || metadata.muscles.includes(filters.muscle)) &&
            (!filters.branch || metadata.branch === filters.branch) &&
            (!filters.yogaStyle || metadata.styles.includes(filters.yogaStyle)) &&
            (!filters.karateDrill || metadata.drill === filters.karateDrill) &&
            (!filters.karateRank || metadata.rank === filters.karateRank) &&
            (!filters.karateStyle || metadata.style === filters.karateStyle) &&
            (!filters.equipment || equipment.includes(filters.equipment));
    };

    // --- Set logging helpers (pure) ---
    const nameKey = name => String(name || '').trim().toLocaleLowerCase('tr');

    // "62,5" / "62.5" / " 60 " / 60 -> number; empty, text and negative values -> null.
    const parseNumber = value => {
        if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
        if (typeof value !== 'string') return null;
        const text = value.trim().replace(',', '.');
        return /^\d+(\.\d+)?$/.test(text) ? Number(text) : null;
    };

    // The plan (antrenmanlar.setler) as one entry per set. Trainer shape: one element per set; older shape: { ad, set, tekrar }.
    const planSets = setler => {
        let list = setler;
        if (typeof list === 'string') {
            try { list = JSON.parse(list); } catch (error) { return []; }
        }
        if (!Array.isArray(list)) return [];
        const counts = {};
        const result = [];
        list.forEach(item => {
            if (!item || typeof item !== 'object') return;
            const exerciseName = String(item.ad || '').trim();
            const older = item.set_no === undefined && item.reps === undefined && item.weight === undefined && item.sure === undefined
                && (item.set !== undefined || item.tekrar !== undefined);
            const copies = older ? Math.max(1, Math.floor(parseNumber(item.set) || 1)) : 1;
            for (let i = 0; i < copies; i++) {
                const key = nameKey(exerciseName);
                counts[key] = (counts[key] || 0) + 1;
                result.push({
                    stepIndex: result.length,
                    exerciseName,
                    setNo: counts[key],
                    targetWeight: older ? null : parseNumber(item.weight),
                    targetReps: parseNumber(older ? item.tekrar : item.reps),
                    targetSeconds: older ? null : parseNumber(item.sure),
                    restSeconds: parseNumber(item.rest_seconds),
                    ...(item.vucut === true && { bodyweight: true }), // the weight is then only what was added (belt, vest)
                    ...(item.tip === 'İzometrik' && { isometric: true })
                });
            }
        });
        return result;
    };

    // A logged row does not say so itself: the plan it was started from knows whether the set is done with body weight.
    const bodyweightLookup = workouts => {
        const plans = new Map((workouts || []).map(workout => [String(workout.id), planSets(workout.setler)]));
        return (session, stepIndex) => plans.get(String(session?.metadata?.workoutId))?.[stepIndex]?.bodyweight === true;
    };

    // Search text: İ/I/ı/i and accented letters all compare equal; every typed word must appear.
    const searchKey = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ı/g, 'i');
    const matchesSearch = (text, keyword) => {
        const key = searchKey(text);
        return searchKey(keyword).split(/\s+/).every(word => key.includes(word));
    };

    // Logged rows grouped by exercise (first appearance); the set number is the position inside the exercise.
    const groupSteps = steps => {
        const groups = new Map();
        [...(steps || [])].sort((a, b) => a.step_index - b.step_index).forEach(step => {
            const key = nameKey(step.exercise_name);
            if (!groups.has(key)) groups.set(key, { exerciseName: step.exercise_name, sets: [] });
            const group = groups.get(key);
            group.sets.push({ setNo: group.sets.length + 1, weight: step.weight, reps: step.reps,
                durationSeconds: step.duration_seconds, stepIndex: step.step_index, id: step.id });
        });
        return [...groups.values()];
    };

    // What the client lifted last time for this exercise (same set number, else that session's last set of it).
    const lastNumbers = (sessions, steps, exerciseName, setNo, excludeSessionId) => {
        const key = nameKey(exerciseName);
        const recent = [...(sessions || [])].filter(session => String(session.id) !== String(excludeSessionId))
            .sort((a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime());
        for (const session of recent) {
            const sets = (steps || []).filter(step => String(step.workout_session_id) === String(session.id) && nameKey(step.exercise_name) === key)
                .sort((a, b) => a.step_index - b.step_index);
            if (!sets.length) continue;
            const pick = sets[setNo - 1] || sets[sets.length - 1];
            return { weight: pick.weight, reps: pick.reps, durationSeconds: pick.duration_seconds };
        }
        return null;
    };

    const restRemaining = (endsAtMs, nowMs) => Math.max(0, Math.ceil((endsAtMs - nowMs) / 1000));
    const formatClock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

    // Turkish number text: decimal comma, no trailing zeros.
    const formatNumber = value => String(Number(Number(value).toFixed(2))).replace('.', ',');
    const formatSet = (weight, reps, seconds, bodyweight = false) => {
        const w = parseNumber(weight);
        const r = parseNumber(reps);
        const s = parseNumber(seconds);
        const left = [bodyweight && 'Vücut ağırlığı', w && `${formatNumber(w)} kg`].filter(Boolean).join(' + ');
        let right = '';
        if (r !== null) right = left ? formatNumber(r) : `${formatNumber(r)} tekrar`;
        else if (s !== null) right = `${formatNumber(s)} sn`;
        return [left, right].filter(Boolean).join(' × ');
    };

    // --- Coach insights (pure): performed sets, personal records, weekly volume, adherence ---
    const DAY_MS = 86400000;
    const pad2 = n => String(n).padStart(2, '0');
    const localDate = value => {
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    };
    // Calendar arithmetic on 'YYYY-MM-DD' strings through UTC, so DST never shifts a day.
    const utcMs = text => { const [y, m, day] = text.split('-').map(Number); return Date.UTC(y, m - 1, day); };
    const addDays = (text, days) => new Date(utcMs(text) + days * DAY_MS).toISOString().slice(0, 10);
    const weekStartOf = date => {
        const text = typeof date === 'string' ? date.slice(0, 10) : localDate(date);
        return addDays(text, -((new Date(utcMs(text)).getUTCDay() + 6) % 7));
    };

    // Epley; 1 rep is the weight itself; no estimate outside 1..12 reps or without a positive weight.
    const estimateOneRepMax = (weight, reps) => {
        const w = parseNumber(weight);
        const r = parseNumber(reps);
        if (!(w > 0) || !(r >= 1) || r > 12) return null;
        return Math.round((r === 1 ? w : w * (1 + r / 30)) * 2) / 2;
    };

    // Sets from trainer-entered workouts and from client session steps, as one flat list. loggedOnly leaves out the trainer's
    // rows: what a client sees as their own progress must be sets they really did, not a plan.
    const performedSets = (workouts, sessions, steps, loggedOnly = false) => {
        const result = [];
        const isBodyweight = bodyweightLookup(workouts);
        const add = (date, name, weight, reps, bodyweight) => {
            if (date && (weight !== null || reps !== null)) result.push({ date, name, key: nameKey(name), weight, reps, ...(bodyweight && { bodyweight }) });
        };
        if (!loggedOnly) (workouts || []).forEach(workout => {
            const date = String(workout.tarih || '').slice(0, 10);
            planSets(workout.setler).forEach(set => add(date, set.exerciseName, set.targetWeight, set.targetReps, set.bodyweight));
        });
        const byId = new Map((sessions || []).map(session => [String(session.id), session]));
        (steps || []).forEach(step => {
            const session = byId.get(String(step.workout_session_id));
            if (!step.completed || !session || (session.status !== 'completed' && session.status !== 'active')) return;
            add(localDate(step.completed_at || session.started_at), step.exercise_name, parseNumber(step.weight), parseNumber(step.reps), isBodyweight(session, step.step_index));
        });
        return result;
    };

    // Earliest set that reached the highest value of `score` (a later tie does not move the record).
    const bestBy = (sets, score) => sets.reduce((best, set) => {
        const value = score(set);
        if (value === null) return best;
        return !best || value > best.value || (value === best.value && set.date < best.date) ? { value, set } : best;
    }, null);
    const maxOf = (sets, score) => sets.reduce((max, set) => Math.max(max, score(set) ?? -Infinity), -Infinity);

    const personalRecords = (sets, today) => {
        const windowStart = addDays(today, -6);
        const groups = new Map();
        (sets || []).filter(set => set.weight > 0 && set.date <= today).forEach(set => {
            if (!groups.has(set.key)) groups.set(set.key, []);
            groups.get(set.key).push(set);
        });
        const e1rmOf = set => set.bodyweight ? null : estimateOneRepMax(set.weight, set.reps); // added weight alone says nothing about a 1RM
        const records = [...groups.values()].map(list => {
            // Heaviest set; at equal weight the most reps (100 kg x 8 beats 100 kg x 3); then the earliest date.
            const top = list.reduce((best, set) => {
                if (!best) return set;
                const order = set.weight - best.weight || (set.reps || 0) - (best.reps || 0) || best.date.localeCompare(set.date);
                return order > 0 ? set : best;
            }, null);
            const weight = { value: top.weight, set: top };
            const e1rm = bestBy(list, e1rmOf);
            const before = list.filter(set => set.date < windowStart);
            const recent = list.filter(set => set.date >= windowStart);
            // An e1RM only counts as beaten when the earlier history had one (sets above 12 reps have none).
            const beats = (score) => { const old = maxOf(before, score); return Number.isFinite(old) && maxOf(recent, score) > old; };
            const isNew = before.length > 0 && recent.length > 0 && (beats(set => set.weight) || beats(e1rmOf));
            return {
                name: weight.set.name,
                key: weight.set.key,
                bestWeight: { value: weight.value, reps: weight.set.reps, date: weight.set.date },
                bestE1rm: e1rm ? { value: e1rm.value, date: e1rm.set.date } : null,
                isNew,
                lastRecordDate: e1rm && e1rm.set.date > weight.set.date ? e1rm.set.date : weight.set.date
            };
        });
        return records.sort((a, b) => b.lastRecordDate.localeCompare(a.lastRecordDate) || a.name.localeCompare(b.name, 'tr'));
    };

    // The heaviest set of each training day of one exercise, oldest first (for the client's chart).
    const heaviestPerDay = (sets, key) => {
        const days = new Map();
        (sets || []).filter(set => set.key === key && set.weight > 0).forEach(set => {
            const best = days.get(set.date);
            if (!best || set.weight > best.weight || (set.weight === best.weight && (set.reps || 0) > (best.reps || 0))) days.set(set.date, set);
        });
        return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    };

    // What a set is measured by: a hold by its time, a loaded set by its weight, a bodyweight set by its repetitions.
    const measureOf = set => {
        const loaded = set.targetWeight > 0 && !set.bodyweight;
        if (set.targetSeconds > 0 && (set.isometric || !loaded)) return 'seconds';
        if (loaded) return 'weight';
        return set.targetReps > 0 ? 'reps' : null;
    };
    // The trainer's chart: every exercise of the workouts (oldest first) in the measure most of its sets use, with the best set of
    // each workout. A workout without such a set gives an empty point. `extra`: kg held or worn in a set that is not measured by weight.
    const exerciseProgress = workouts => {
        const exercises = new Map();
        (workouts || []).forEach(workout => {
            const inWorkout = new Map();
            planSets(workout.setler).filter(set => set.exerciseName).forEach(set => {
                const key = nameKey(set.exerciseName);
                inWorkout.set(key, [...(inWorkout.get(key) || []), set]);
            });
            inWorkout.forEach((sets, key) => {
                if (!exercises.has(key)) exercises.set(key, { key, name: sets[0].exerciseName, days: [] });
                exercises.get(key).days.push({ date: workout.tarih, sets });
            });
        });
        const valueOf = { weight: set => set.targetWeight, seconds: set => set.targetSeconds, reps: set => set.targetReps };
        return [...exercises.values()].map(({ key, name, days }) => {
            const used = days.flatMap(day => day.sets.map(measureOf));
            const count = measure => used.filter(item => item === measure).length;
            const measure = Object.keys(valueOf).reduce((best, item) => count(item) > count(best) ? item : best);
            if (!count(measure)) return null;
            return { key, name, measure, points: days.map(({ date, sets }) => {
                const best = bestBy(sets.filter(set => measureOf(set) === measure), valueOf[measure]);
                return { date, value: best ? best.value : null, extra: best && measure !== 'weight' ? best.set.targetWeight || 0 : 0 };
            }) };
        }).filter(Boolean);
    };

    // Shown right after a workout: its length, sets, weight moved, and exercises heavier than in every earlier workout.
    const sessionSummary = (session, sessions, steps) => {
        const own = (steps || []).filter(step => step.completed && String(step.workout_session_id) === String(session.id));
        const minutes = Math.round((new Date(session.ended_at).getTime() - new Date(session.started_at).getTime()) / 60000);
        const sets = performedSets([], [session], own, true);
        const earlier = performedSets([], (sessions || []).filter(row => new Date(row.started_at) < new Date(session.started_at)), steps, true);
        return {
            minutes: minutes >= 1 && minutes <= 360 ? minutes : null, // a workout left open overnight has no meaningful length
            sets: own.length,
            tonnage: sets.reduce((sum, set) => sum + (set.weight || 0) * (set.reps || 0), 0),
            records: [...new Set(sets.map(set => set.key))].map(key => {
                const [best] = heaviestPerDay(sets, key).sort((a, b) => b.weight - a.weight);
                const before = maxOf(earlier.filter(set => set.key === key), set => set.weight);
                return best && before > 0 && best.weight > before ? { name: best.name, weight: best.weight } : null;
            }).filter(Boolean)
        };
    };

    const weeklyVolume = (sets, muscleMap, weekStart) => {
        const weekEnd = addDays(weekStart, 6);
        const totals = new Map();
        (sets || []).filter(set => set.date >= weekStart && set.date <= weekEnd).forEach(set => {
            const muscles = muscleMap?.get(set.key);
            // A set counts fully for every muscle it hits (the usual "sets per muscle" convention).
            (muscles && muscles.length ? muscles : ['Diğer']).forEach(muscle => {
                const row = totals.get(muscle) || { muscle, sets: 0, tonnage: 0 };
                row.sets += 1;
                row.tonnage += set.weight !== null && set.reps !== null ? set.weight * set.reps : 0;
                totals.set(muscle, row);
            });
        });
        return [...totals.values()].sort((a, b) => b.sets - a.sets || a.muscle.localeCompare(b.muscle, 'tr'));
    };

    const adherence = (schedules, attendance, sets, today, weeks = 4) => {
        const declined = new Set((attendance || []).filter(row => row.status === 'declined')
            .map(row => `${row.schedule_id}|${String(row.occurrence_date).slice(0, 10)}`));
        const perWeek = [];
        for (let i = weeks - 1; i >= 0; i--) {
            const weekStart = addDays(weekStartOf(today), -7 * i);
            const doneDates = new Set();
            let planned = 0;
            for (let day = 0; day < 7; day++) {
                const date = addDays(weekStart, day);
                if (date > today) break;
                // A schedule row is planned only from the day it was created.
                planned += (schedules || []).filter(s => Number(s.day_of_week) === day + 1 && !declined.has(`${s.id}|${date}`) &&
                    !(s.created_at && localDate(s.created_at) > date)).length;
                if ((sets || []).some(set => set.date === date)) doneDates.add(date);
            }
            perWeek.push({ weekStart, planned, done: Math.min(doneDates.size, planned) });
        }
        const planned = perWeek.reduce((sum, week) => sum + week.planned, 0);
        const done = perWeek.reduce((sum, week) => sum + week.done, 0);
        return { planned, done, ratio: planned ? done / planned : null, perWeek };
    };

    const lastWorkout = workouts => (workouts || []).reduce((best, row) => {
        if (!best) return row;
        const byDate = String(row.tarih).localeCompare(String(best.tarih));
        const byId = Number(row.id) - Number(best.id) || String(row.id).localeCompare(String(best.id));
        return (byDate || byId) > 0 ? row : best;
    }, null);

    // The seven days up to today, and per client the days with a finished workout or a ticked exercise.
    const lastSevenDays = (today = localDate(new Date())) => Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
    const trainedDaysByMember = (sessions, completions) => {
        const result = new Map();
        const add = (member, date) => {
            const key = String(member);
            if (!result.has(key)) result.set(key, new Set());
            result.get(key).add(date);
        };
        (sessions || []).filter(row => row.status === 'completed').forEach(row => add(row.member_id, localDate(row.started_at)));
        (completions || []).filter(row => row.completed).forEach(row => add(row.member_id, String(row.completion_date).slice(0, 10)));
        return result;
    };

    // What the client's "Bugün" screen shows: the next weekly session, the days trained this week and the weight trend.
    const todaySummary = ({ schedules, sessions, completions, measurements }, now = new Date()) => {
        const today = localDate(now);
        const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
        const weekday = now.getDay() || 7;
        const next = (schedules || []).map(schedule => {
            const daysAhead = (Number(schedule.day_of_week) - weekday + 7) % 7;
            // A session stays "today" until it ends; after that its next date is a week away.
            const over = daysAhead === 0 && String(schedule.end_time || schedule.start_time).slice(0, 5) <= time;
            return { schedule, daysAhead: over ? 7 : daysAhead };
        }).sort((a, b) => a.daysAhead - b.daysAhead || a.schedule.start_time.localeCompare(b.schedule.start_time))[0];
        const trained = new Set([
            ...(sessions || []).filter(row => row.status === 'completed').map(row => localDate(row.started_at)),
            ...(completions || []).filter(row => row.completed).map(row => String(row.completion_date).slice(0, 10))
        ].filter(date => date && date >= weekStartOf(today) && date <= today));
        const weights = (measurements || []).map(row => ({ date: String(row.tarih), value: parseNumber(row.weight) }))
            .filter(row => row.value !== null).sort((a, b) => b.date.localeCompare(a.date));
        return {
            next: next ? { ...next, date: addDays(today, next.daysAhead) } : null,
            trainedDays: trained.size,
            trainedToday: trained.has(today),
            weight: weights[0]?.value ?? null,
            weightChange: weights.length > 1 ? weights[0].value - weights[1].value : null
        };
    };

    // Whole years since a birth date (YYYY-MM-DD); null if it is missing, invalid, in the future or not a possible age.
    const ageOn = (birthDate, now = new Date()) => {
        const [year, month, day] = String(birthDate || '').slice(0, 10).split('-').map(Number);
        if (!year || !month || !day) return null;
        const hadBirthday = now.getMonth() + 1 > month || (now.getMonth() + 1 === month && now.getDate() >= day);
        const age = now.getFullYear() - year - (hadBirthday ? 0 : 1);
        return age >= 0 && age <= 120 ? age : null;
    };

    // Opens WhatsApp with a ready message; the trainer reads it and presses send. A number that is not clearly a phone number
    // is left out, and WhatsApp then asks whom to send to. Never put health data in here: the text goes through WhatsApp.
    const whatsappLink = (name, phone, sessionsLeft = null) => {
        const digits = String(phone || '').replace(/[^\d+]/g, '').replace(/^00/, '+');
        const local = digits.match(/^(?:\+?90|0)?(5\d{9})$/);
        const number = local ? `90${local[1]}` : /^\+[1-9]\d{8,14}$/.test(digits) ? digits.slice(1) : '';
        const left = sessionsLeft === null ? null : Number(String(sessionsLeft).replace(',', '.'));
        const text = `Merhaba ${String(name || '').trim().split(/\s+/)[0]}, ${left === null ? ''
            : `${left > 0 ? `paketinizde ${formatNumber(left)} seans kaldı` : 'paketiniz tamamlandı'}. Yenilemek ister misiniz?`}`;
        return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
    };

    // The onboarding branches as one readable line per topic, for the client columns the trainer already reads.
    const assessmentSummary = answers => {
        const line = (...parts) => parts.flat().filter(Boolean).join(' · ');
        const list = value => (value || []).join(', ');
        return {
            health: answers.saglik_durumu === 'Evet'
                ? line(list(answers.saglik_bolgesi), answers.saglik_gecmisi, `Doktor kısıtlaması: ${answers.doktor_kisitlamasi}`, `İlaç: ${answers.ilaclar}`) : 'Yok',
            allergies: answers.beslenme_durumu === 'Evet' ? line(list(answers.beslenme_turu), answers.alerjiler) : 'Yok',
            sport: line(answers.spor_deneyimi, answers.spor_gecmisi, answers.baslangic_endiseleri && `Endişeler: ${list(answers.baslangic_endiseleri)}`),
            goal: line(answers.hedef, answers.hedef_kilo && `Hedef ${answers.hedef_kilo} kg`, answers.hedef_sure,
                answers.karate_deneyimi && `Deneyim: ${answers.karate_deneyimi}`, answers.karate_kusagi && `${answers.karate_kusagi} kuşak`,
                list(answers.saglik_hedefleri), answers.beklentiler)
        };
    };

    window.TrainerProExerciseDomain = { normalize, matchesFilters, parseNumber, planSets, groupSteps, lastNumbers, restRemaining, formatClock, formatNumber, formatSet,
        performedSets, bodyweightLookup, searchKey, matchesSearch, estimateOneRepMax, personalRecords, heaviestPerDay, exerciseProgress, sessionSummary, weeklyVolume, adherence, lastWorkout, lastSevenDays, trainedDaysByMember, weekStartOf, todaySummary, ageOn, whatsappLink, assessmentSummary };
})();
