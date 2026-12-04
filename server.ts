import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  PHOTOS_DIR,
  addCustomFood,
  createMeal,
  deleteMeal,
  getAllMeals,
  getAllMealsWithPhotos,
  getGoals,
  getMealsByDate,
  getRangeAggregates,
  searchFoods,
  updateGoals,
  updateMeal,
} from './server/db.ts';
import { analyzeMealPhoto } from './server/gemini.ts';

const PORT = Number(process.env.PORT) || 3000;
const app = express();

app.use(express.json({ limit: '25mb' }));

// Serve stored meal photos securely from disk
app.get('/api/photos/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  const fullPath = path.join(PHOTOS_DIR, safeName);
  if (!fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Photo introuvable.' });
    return;
  }
  res.sendFile(fullPath);
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', app: 'NutriSnap' });
});

app.get('/api/goals', (_req, res) => {
  res.json(getGoals());
});

app.put('/api/goals', (req, res) => {
  try {
    const updated = updateGoals(req.body ?? {});
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: 'Impossible de mettre à jour les objectifs.' });
  }
});

app.get('/api/foods', (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  res.json(searchFoods(q));
});

app.post('/api/foods', (req, res) => {
  try {
    const body = req.body ?? {};
    if (!body.name) {
      res.status(400).json({ error: "Le nom de l'aliment est requis." });
      return;
    }
    const created = addCustomFood({
      name: String(body.name),
      defaultGrams: Math.max(1, Number(body.defaultGrams) || 100),
      caloriesPer100g: Math.max(0, Number(body.caloriesPer100g) || 0),
      carbsPer100g: Math.max(0, Number(body.carbsPer100g) || 0),
      proteinPer100g: Math.max(0, Number(body.proteinPer100g) || 0),
      fatPer100g: Math.max(0, Number(body.fatPer100g) || 0),
      categoryHint: String(body.categoryHint || 'Personnalisé'),
    });
    res.status(201).json(created);
  } catch (err) {
    res.status(500).json({ error: "Erreur lors de l'ajout de l'aliment." });
  }
});

app.get('/api/meals', (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : '';
  if (!date) {
    res.json(getAllMeals());
    return;
  }
  res.json(getMealsByDate(date));
});

app.get('/api/meals/range', (req, res) => {
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to = typeof req.query.to === 'string' ? req.query.to : '';
  if (!from || !to) {
    res.status(400).json({ error: 'Paramètres from et to requis.' });
    return;
  }
  res.json(getRangeAggregates(from, to));
});

app.get('/api/meals/photos', (_req, res) => {
  res.json(getAllMealsWithPhotos());
});

app.post('/api/meals', (req, res) => {
  try {
    const body = req.body ?? {};
    if (!body.date || !body.category || !Array.isArray(body.items) || body.items.length === 0) {
      res.status(400).json({ error: 'Date, catégorie et au moins un aliment sont requis.' });
      return;
    }
    const meal = createMeal({
      date: String(body.date),
      time: String(body.time || '12:00'),
      category: body.category,
      title: String(body.title || 'Repas'),
      photoBase64: body.photoBase64 ?? null,
      isAiEstimated: Boolean(body.isAiEstimated),
      notes: String(body.notes || ''),
      items: body.items,
    });
    res.status(201).json(meal);
  } catch (err) {
    console.error('createMeal error:', err);
    res.status(500).json({ error: "Impossible d'enregistrer le repas." });
  }
});

app.put('/api/meals/:id', (req, res) => {
  try {
    const updated = updateMeal(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Repas introuvable.' });
      return;
    }
    res.json(updated);
  } catch (err) {
    console.error('updateMeal error:', err);
    res.status(500).json({ error: 'Impossible de modifier le repas.' });
  }
});

app.delete('/api/meals/:id', (req, res) => {
  const deleted = deleteMeal(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Repas introuvable.' });
    return;
  }
  res.json({ deleted: true });
});

app.post('/api/analyze-photo', async (req, res) => {
  try {
    const { imageBase64, mimeType } = req.body ?? {};
    if (!imageBase64 || typeof imageBase64 !== 'string') {
      res.status(400).json({ error: 'Aucune image fournie.' });
      return;
    }
    const result = await analyzeMealPhoto(imageBase64, mimeType || 'image/jpeg');
    res.json(result);
  } catch (err: unknown) {
    console.error('Gemini analyze-photo error:', err);
    const message =
      err instanceof Error
        ? err.message
        : "L'analyse visuelle n'a pas pu aboutir.";
    res.status(502).json({
      error: message,
      fallbackSuggested: true,
    });
  }
});

app.get('/api/export', async (_req, res) => {
  try {
    const zip = new JSZip();
    const goals = getGoals();
    const meals = getAllMeals();

    const exportJson = {
      exportedAt: new Date().toISOString(),
      app: 'NutriSnap',
      goals,
      meals,
    };
    zip.file('nutrisnap-donnees.json', JSON.stringify(exportJson, null, 2));

    const csvLines = [
      'date,heure,categorie,repas,aliment,portion_g,calories_kcal,glucides_g,proteines_g,lipides_g,estimation_ia,photo',
    ];
    for (const meal of meals) {
      for (const item of meal.items) {
        const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
        csvLines.push(
          [
            meal.date,
            meal.time,
            meal.category,
            escapeCsv(meal.title),
            escapeCsv(item.name),
            item.portionGrams,
            item.calories,
            item.carbs,
            item.protein,
            item.fat,
            meal.isAiEstimated ? 'oui' : 'non',
            meal.photoFilename || '',
          ].join(',')
        );
      }
    }
    zip.file('nutrisnap-repas.csv', csvLines.join('\n'));

    const photosFolder = zip.folder('photos');
    if (photosFolder) {
      for (const meal of meals) {
        if (meal.photoFilename) {
          const p = path.join(PHOTOS_DIR, meal.photoFilename);
          if (fs.existsSync(p)) {
            photosFolder.file(meal.photoFilename, fs.readFileSync(p));
          }
        }
      }
    }

    const buffer = await zip.generateAsync({ type: 'nodebuffer' });
    const today = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nutrisnap-export-${today}.zip"`
    );
    res.send(buffer);
  } catch (err) {
    console.error('Export error:', err);
    res.status(500).json({ error: "Erreur lors de l'exportation." });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NutriSnap server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
