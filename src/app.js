const express = require('express');
const path = require('node:path');
const apiRouter = require('./routes');

const app = express();

app.use('/api/v1/ai/classify', express.json({ limit: '8mb' }));
app.use(express.json({ limit: '100kb' }));
app.use('/api/v1', apiRouter);
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use((req, res) => {
  res.status(404).json({ message: 'Not found.' });
});

// Express 5 forwards rejected async handlers here.
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (error && error.type === 'entity.too.large') {
    return res.status(413).json({
      message: 'The uploaded file is too large. Please choose a smaller image.',
    });
  }
  console.error(error);
  return res.status(500).json({ message: 'Something went wrong. Please try again.' });
});

module.exports = app;
