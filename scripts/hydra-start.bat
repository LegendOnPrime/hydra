@echo off
REM Starts the Hydra server. Builds the web app first if it has never been built,
REM so a fresh clone works from a single click.
cd /d "%~dp0.."
if not exist "apps\web\dist\index.html" (
  call npm run build
)
call npm start --workspace=@hydra/server
