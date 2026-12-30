import Link from "next/link";
import { auth } from "@/lib/auth/auth";
import { prisma } from "@/lib/db/prisma";
import { updateProfileName, updateOptimizationDomains, updateNutritionSettings, updateSchoolSettings } from "@/lib/settings/actions";
import { isRealAIConfigured } from "@/lib/ai/provider";
import { EDUCATION_SYSTEMS } from "@/lib/data/cambridge";
import { parseEducationSystems } from "@/lib/ai/academic-prompt";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { DeleteAccountButton } from "@/components/settings/danger-zone";
import { AIConnectionTest } from "@/components/settings/ai-connection-test";
import { VoiceConnectionTest } from "@/components/settings/voice-connection-test";
import { ExpressionPicker } from "@/components/settings/expression-picker";
import { MicrophoneCheck } from "@/components/settings/microphone-check";
import { RestoreBackupPanel } from "@/components/settings/restore-backup-panel";
import { backupStatus } from "@/lib/export/backup-status";
import {
  aiCheck,
  backupCheck,
  databaseCheck,
  photoFilesCheck,
  timezoneCheck,
  photoStorageCheck,
  signupCheck,
  summarize,
  humanVoiceCheck
} from "@/lib/config/setup-checks";
import { getAIHealth } from "@/lib/ai/health";
import { UPLOAD_ROOT, uploadedImageExists } from "@/lib/uploads/save-image";
import { SetupChecksCard } from "@/components/settings/setup-checks-card";
import { schemaCheck } from "@/lib/config/schema-check";
import { findDeployedSchemaGaps } from "@/lib/config/schema-probe";
import { humanVoiceId, isHumanVoiceConfigured } from "@/lib/ai/voice/human-voice";
import { getSignupState } from "@/lib/auth/signup-state";
import { GoogleClassroomCard } from "@/components/settings/google-classroom-card";
import { getGoogleConnection } from "@/lib/google/connection";
import { googleConfigProblem, isGoogleConfigured } from "@/lib/google/config";
import { Badge } from "@/components/ui/badge";

export default async function SettingsPage({
  searchParams,
}: {
  // The Google callback comes back here with a short code saying how it went.
  searchParams: Promise<{ google?: string }>;
}) {
  const { google: googleCode } = await searchParams;
  const session = await auth();
  const userId = session!.user.id;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const school = await prisma.school.findUnique({ where: { userId } });
  const selectedSystems = parseEducationSystems(school?.educationSystem);
  const backup = backupStatus(user.lastBackupAt);
  const googleConnection = await getGoogleConnection(userId);

  /**
   * The photo paths this account has, checked against the disk.
   *
   * Capped, and newest first. This runs on every visit to Settings, and an
   * unbounded stat per photo turns a page into a filesystem sweep on the one
   * account that has years of them. The newest are also where a deploy's
   * damage shows first, and the card says how many it looked at rather than
   * implying it looked at everything.
   */
  const PHOTOS_TO_CHECK = 200;
  const [notePhotos, notePhotoCount, bodyPhotos, bodyPhotoCount, mealPhotos, mealPhotoCount] = await Promise.all([
    prisma.notePhoto.findMany({
      where: { userId },
      select: { imagePath: true },
      orderBy: { createdAt: "desc" },
      take: PHOTOS_TO_CHECK,
    }),
    prisma.notePhoto.count({ where: { userId } }),
    prisma.bodyPhoto.findMany({
      where: { userId },
      select: { imagePath: true },
      orderBy: { date: "desc" },
      take: PHOTOS_TO_CHECK,
    }),
    prisma.bodyPhoto.count({ where: { userId } }),
    prisma.meal.findMany({
      where: { userId, imagePath: { not: null } },
      select: { imagePath: true },
      orderBy: { date: "desc" },
      take: PHOTOS_TO_CHECK,
    }),
    prisma.meal.count({ where: { userId, imagePath: { not: null } } }),
  ]);

  const imagePaths = [...notePhotos, ...bodyPhotos, ...mealPhotos]
    .map((row) => row.imagePath)
    .filter((imagePath): imagePath is string => typeof imagePath === "string");
  const totalPhotos = notePhotoCount + bodyPhotoCount + mealPhotoCount;
  const present = await Promise.all(imagePaths.map((imagePath) => uploadedImageExists(imagePath)));
  const missingPhotos = present.filter((exists) => !exists).length;

  const isProduction = process.env.NODE_ENV === "production";
  const signup = await getSignupState();
  // First in the list on purpose: a missing table is not a risk to come, it is
  // a feature that is broken right now, and it makes other checks here lie.
  const schemaGaps = await findDeployedSchemaGaps();

  const checks = [
    schemaCheck(schemaGaps),
    signupCheck(signup),
    photoStorageCheck(UPLOAD_ROOT, isProduction),
    photoFilesCheck({ total: totalPhotos, missing: missingPhotos, checked: imagePaths.length }),
    databaseCheck(process.env.DATABASE_URL, isProduction),
    // Resolved rather than read from TZ: the server may have been given a zone
    // some other way, and what matters is the one dates are actually built in.
    timezoneCheck(Intl.DateTimeFormat().resolvedOptions().timeZone),
    aiCheck(getAIHealth()),
    humanVoiceCheck(isHumanVoiceConfigured(), humanVoiceId()),
    backupCheck(user.lastBackupAt),
  ];
  const summary = summarize(checks);

  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <Card className="mt-6">
        <CardHeader><CardTitle>Is everything set up right?</CardTitle></CardHeader>
        <CardContent>
          <p className="mb-3 text-xs text-muted">
            What survives the next deploy, and what doesn&apos;t. If something here is red, fix that before adding
            anything you would miss.
          </p>
          <SetupChecksCard checks={checks} summary={summary} />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
        <CardContent>
          <form action={updateProfileName} className="flex flex-wrap items-end gap-2">
            <div className="flex-1">
              <label className="mb-1 block text-xs text-muted">Name</label>
              <input name="name" defaultValue={user.name ?? ""} className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <Button type="submit" size="sm" variant="secondary">Save</Button>
          </form>
          <p className="mt-2 text-xs text-muted">{user.email}</p>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>How your AI talks</CardTitle></CardHeader>
        <CardContent>
          <p className="mb-3 text-xs text-muted">
            The same setting for your school AI and the AI Coach — it changes the words they choose, how fast and
            how brightly they are read out, and, where an ElevenLabs key is set, how much the voice itself performs.
          </p>
          <ExpressionPicker current={user.aiExpression} />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Google Classroom</CardTitle></CardHeader>
        <CardContent>
          <GoogleClassroomCard
            connection={googleConnection}
            configured={isGoogleConfigured()}
            configProblem={googleConfigProblem()}
            callbackCode={googleCode ?? null}
          />
        </CardContent>
      </Card>

      {school && (
        <Card className="mt-4">
          <CardHeader><CardTitle>Your school</CardTitle></CardHeader>
          <CardContent>
            <form action={updateSchoolSettings} className="flex flex-col gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted">School name</label>
                <input name="schoolName" defaultValue={school.name} className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-muted">Education system — tick every level you&rsquo;re taking</label>
                <div className="flex flex-col gap-2">
                  {EDUCATION_SYSTEMS.map((sys) => (
                    <label key={sys.value} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="educationSystems" value={sys.value} defaultChecked={selectedSystems.includes(sys.value)} />
                      {sys.label}
                    </label>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted">
                  Taking IGCSE and A Level subjects side by side? Tick both — the AI then asks which level a question
                  is at instead of guessing.
                </p>
              </div>
              <Button type="submit" size="sm" variant="secondary" className="self-start">Save</Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card className="mt-4">
        <CardHeader><CardTitle>What are you optimizing?</CardTitle></CardHeader>
        <CardContent>
          <form action={updateOptimizationDomains} className="flex flex-col gap-3">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="optimizeSchool" defaultChecked={user.optimizeSchool} /> 🎓 School</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="optimizeGym" defaultChecked={user.optimizeGym} /> 🏋️ Gym</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="optimizeFootball" defaultChecked={user.optimizeFootball} /> ⚽ Football</label>
            <div className="mt-2 border-t border-border pt-3">
              <label className="mb-1.5 block text-xs font-medium text-muted" htmlFor="mainFocus">
                Main focus — where most of your effort goes
              </label>
              <select
                id="mainFocus"
                name="mainFocus"
                defaultValue={user.mainFocus}
                className="w-full max-w-xs rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              >
                <option value="balanced">⚖️ Balanced — keep all equal</option>
                <option value="school">🎓 School</option>
                <option value="gym">🏋️ Gym</option>
                <option value="football">⚽ Football</option>
              </select>
              <p className="mt-1.5 text-xs text-muted">
                The AI Coach leans this way when school, gym and football want the same hours.
              </p>
            </div>
            <Button type="submit" size="sm" variant="secondary" className="self-start">Save</Button>
          </form>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Nutrition & Calorie Estimates</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            Optional — used only to roughly estimate calories burned per workout and show a daily balance. Never a
            diet target the app pushes on you.
          </p>
          <form action={updateNutritionSettings} className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1 block text-xs text-muted">Body weight (kg)</label>
              <input name="weightKg" type="number" min={20} max={250} defaultValue={user.weightKg ?? ""} className="w-28 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Target weight (kg, your own goal)</label>
              <input name="targetWeightKg" type="number" min={20} max={250} defaultValue={user.targetWeightKg ?? ""} className="w-28 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Daily calorie goal (optional, your own number)</label>
              <input name="dailyCalorieGoal" type="number" min={0} defaultValue={user.dailyCalorieGoal ?? ""} className="w-40 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Daily protein goal (g)</label>
              <input name="dailyProteinGoalG" type="number" min={0} defaultValue={user.dailyProteinGoalG} className="w-32 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Daily carbs goal (g)</label>
              <input name="dailyCarbsGoalG" type="number" min={0} defaultValue={user.dailyCarbsGoalG} className="w-32 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Daily fat goal (g)</label>
              <input name="dailyFatGoalG" type="number" min={0} defaultValue={user.dailyFatGoalG} className="w-32 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted">Daily water goal (ml)</label>
              <input name="dailyWaterGoalMl" type="number" min={0} step={250} defaultValue={user.dailyWaterGoalMl} className="w-32 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
            </div>
            <Button type="submit" size="sm" variant="secondary">Save</Button>
          </form>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Baseline Assessments</CardTitle></CardHeader>
        <CardContent className="flex items-center justify-between">
          <p className="text-sm text-muted">See or retake your &quot;where do you stand&quot; self-assessment for each area.</p>
          <Link href="/assessment"><Button variant="outline" size="sm">Open</Button></Link>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Appearance</CardTitle></CardHeader>
        <CardContent className="flex items-center justify-between">
          <p className="text-sm text-muted">Light / dark mode</p>
          <ThemeToggle />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>AI Coach</CardTitle></CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
          <p className="text-sm text-muted">
            {isRealAIConfigured
              ? "Connected to a real Claude-backed AI — genuine subject tutoring in School (framed for your Cambridge IGCSE/AS/A-Level level) plus richer AI Coach chat replies."
              : "Running on the built-in rule-based coach — it only ever reasons over your own stored data. Set ANTHROPIC_API_KEY in your .env to enable real subject tutoring and chat."}
          </p>
            <Badge variant={isRealAIConfigured ? "success" : "accent"}>{isRealAIConfigured ? "LLM connected" : "Rule-based"}</Badge>
          </div>
          <AIConnectionTest />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>The voice it talks in</CardTitle></CardHeader>
        <CardContent>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted">
              {isHumanVoiceConfigured()
                ? "An ElevenLabs key is set, so replies are spoken in a real voice. If it still sounds like your browser's own voice, press the button — a key being present is not the same as ElevenLabs accepting it."
                : "No ElevenLabs key, so replies are read by your browser's own voice. Set ELEVENLABS_API_KEY where the app's environment variables are, and ELEVENLABS_VOICE_ID to choose the voice."}
            </p>
            <Badge variant={isHumanVoiceConfigured() ? "success" : "accent"}>
              {isHumanVoiceConfigured() ? "Human voice" : "Browser voice"}
            </Badge>
          </div>
          <VoiceConnectionTest />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Microphone</CardTitle></CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-muted">
            Dictation is used by the AI Coach and by the class recorder in School. It depends on the device you&apos;re
            holding, not on this app — so check it here, on that device.
          </p>
          <MicrophoneCheck />
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader><CardTitle>Data & Privacy</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            Your data is stored in this app&apos;s own database and is never used to generate fake syllabus content,
            league data, or medical advice. This app does not diagnose health conditions or recommend extreme diets or
            training — if something feels physically or mentally off, please talk to a parent, coach, or doctor.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Download everything</p>
              <p className="text-xs text-muted">
                One file with all your data and photos — keep it somewhere else, so this app is never the only copy.
              </p>
              <p
                className={`mt-1 text-xs ${backup.stale ? "text-warning" : "text-muted"}`}
                data-testid="backup-age"
              >
                {backup.label}
                {backup.stale && backup.kind === "done" ? " — worth doing again" : ""}
              </p>
            </div>
            <a
              href="/api/export"
              download
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition hover:bg-surface-muted"
            >
              Download backup
            </a>
          </div>
          <div className="border-t border-border pt-3">
            <p className="text-sm font-medium">Restore a backup</p>
            <p className="mb-2 text-xs text-muted">
              Put a downloaded backup back in — after a new install, a lost phone, or a bad day. It replaces what
              this account holds now with what is in the file.
            </p>
            <RestoreBackupPanel />
          </div>
          <div className="flex items-center justify-between border-t border-border pt-3">
            <p className="text-sm font-medium">Delete account</p>
            <DeleteAccountButton />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
